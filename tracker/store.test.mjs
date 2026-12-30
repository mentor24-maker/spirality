import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_ROLE, MAX_ATTACHMENT, normalizePhone, openStore, OVERVIEW_MAX, PERMISSIONS, ROLES, StoreError, STATUSES } from './store.mjs';

/** A fresh store on disk, with one operator, one machine and one project. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'tracker.db');
  let tick = 0;
  const store = openStore(path, { now: () => new Date(Date.UTC(2026, 9, 26, 12, 0, tick++)).toISOString() });
  const human = store.createActor({ kind: 'human', name: 'Operator' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
  const cleanup = () => { store.close(); rmSync(dir, { recursive: true, force: true }); };
  return { dir, path, store, human, machine, cleanup };
}

test('the store knows exactly the eight statuses from lib/loopStatuses.js', () => {
  assert.deepEqual([...STATUSES].sort(), [
    'building', 'in review', 'live', 'needs your input', 'queued', 'ready to launch', 'requested', 'rework',
  ]);
});

test('filing a ticket gives it the project prefix and next number, and it reads back', () => {
  const { store, machine, cleanup } = fixture();
  try {
    const a = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'First', status: 'Queued', priority: 'High', tags: ['tracker'] });
    const b = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Second', status: 'queued' });
    assert.equal(a.id, 'AL-1');
    assert.equal(b.id, 'AL-2');
    const read = store.getTicket('AL-1');
    assert.equal(read.name, 'First');
    assert.equal(read.status, 'queued');
    assert.equal(read.priority, 'high');
    assert.deepEqual(read.tags, ['tracker']);
    assert.equal(read.version, 1);
    assert.equal(read.project, 'alpha');
    assert.equal(store.getTicket('AL-99'), null);
  } finally { cleanup(); }
});

test('two projects number their tickets independently, each with its own prefix', () => {
  const { store, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'a', status: 'queued' });
    const b = store.fileTicket({ project: 'beta', actor: machine.id, name: 'b', status: 'queued' });
    assert.equal(b.id, 'BE-1');
    assert.throws(() => store.createProject({ slug: 'gamma', name: 'G', prefix: 'AL' }), { code: 'duplicate-project' });
    assert.throws(() => store.createProject({ slug: 'delta', name: 'D', prefix: 'sp-' }), { code: 'bad-prefix' });
  } finally { cleanup(); }
});

test('an unknown status is refused, on filing, on changing and on listing, and nothing is written', () => {
  const { store, machine, cleanup } = fixture();
  try {
    assert.throws(() => store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'done' }),
      (err) => err instanceof StoreError && err.code === 'unknown-status');
    assert.equal(store.listTickets('alpha').length, 0);
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    assert.throws(() => store.changeTicket(t.id, { actor: machine.id, status: 'closed' }), { code: 'unknown-status' });
    assert.throws(() => store.changeTicket(t.id, { actor: machine.id, ifStatus: 'pending', status: 'building' }), { code: 'unknown-status' });
    assert.throws(() => store.listTickets('alpha', { status: 'complete' }), { code: 'unknown-status' });
    const after = store.getTicket(t.id);
    assert.equal(after.status, 'queued');
    assert.equal(after.version, 1);
    assert.equal(store.listEvents(t.id).length, 1);
  } finally { cleanup(); }
});

test('a guarded move succeeds when the ticket is where the caller said, and the version goes up by one', () => {
  const { store, machine, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    const r = store.changeTicket(t.id, { actor: machine.id, ifStatus: 'Queued', ifVersion: 1, status: 'Building' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.changed, ['status']);
    assert.equal(r.ticket.status, 'building');
    assert.equal(r.ticket.version, 2);
    assert.deepEqual(store.getTicket(t.id), r.ticket);
  } finally { cleanup(); }
});

test('a guarded move is refused when the status has moved, naming where it is now, with nothing written', () => {
  const { store, machine, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    store.changeTicket(t.id, { actor: machine.id, status: 'in review' });
    const before = store.getTicket(t.id);
    const eventsBefore = store.listEvents(t.id).length;

    const r = store.changeTicket(t.id, { actor: machine.id, ifStatus: 'queued', status: 'building', loopNote: 'claimed' });
    assert.deepEqual(r, { ok: false, refused: 'moved', ticket: t.id, status: 'in review', version: 2 });
    assert.deepEqual(store.getTicket(t.id), before);
    assert.equal(store.listEvents(t.id).length, eventsBefore);

    const v = store.changeTicket(t.id, { actor: machine.id, ifVersion: 1, priority: 'low' });
    assert.equal(v.ok, false);
    assert.equal(v.refused, 'moved');
    assert.deepEqual(store.getTicket(t.id), before);
  } finally { cleanup(); }
});

test('two claims of one Queued ticket from two connections: exactly one wins', () => {
  const { path, store, machine, cleanup } = fixture();
  const other = openStore(path);
  try {
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    const first = store.changeTicket(t.id, { actor: machine.id, ifStatus: 'queued', status: 'building' });
    const second = other.changeTicket(t.id, { actor: machine.id, ifStatus: 'queued', status: 'building' });
    assert.equal([first, second].filter((r) => r.ok).length, 1);
    assert.equal(second.refused, 'moved');
    assert.equal(store.listEvents(t.id).filter((e) => e.field === 'status').length, 1);
  } finally { other.close(); cleanup(); }
});

test('eight claims of one Queued ticket racing in eight threads: exactly one wins', async () => {
  const { path, store, machine, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    const storeUrl = new URL('./store.mjs', import.meta.url).href;
    const source = `
      import { workerData, parentPort } from 'node:worker_threads';
      const { openStore } = await import(workerData.storeUrl);
      const s = openStore(workerData.path);
      Atomics.wait(new Int32Array(workerData.gate), 0, 0);
      const r = s.changeTicket(workerData.id, { actor: workerData.actor, ifStatus: 'queued', status: 'building', loopNote: 'claimed by ' + workerData.n });
      s.close();
      parentPort.postMessage(r.ok);
    `;
    const gate = new SharedArrayBuffer(4);
    const results = Array.from({ length: 8 }, (_, n) => new Promise((resolve, reject) => {
      const w = new Worker(source, { eval: true, type: 'module', workerData: { storeUrl, path, id: t.id, actor: machine.id, n, gate } });
      w.once('message', resolve);
      w.once('error', reject);
    }));
    // Give every thread time to open its connection, then release them at once.
    await new Promise((r) => setTimeout(r, 300));
    Atomics.store(new Int32Array(gate), 0, 1);
    Atomics.notify(new Int32Array(gate), 0);
    const wins = (await Promise.all(results)).filter(Boolean).length;
    assert.equal(wins, 1);
    const after = store.getTicket(t.id);
    assert.equal(after.status, 'building');
    assert.equal(after.version, 2);
    assert.equal(store.listEvents(t.id).filter((e) => e.field === 'status').length, 1);
  } finally { cleanup(); }
});

test('every change leaves one event per changed field, with actor, from, to and time', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    assert.deepEqual(store.listEvents(t.id).map((e) => [e.field, e.from, e.to]), [['created', null, 'queued']]);

    store.changeTicket(t.id, { actor: machine.id, status: 'building' });
    store.changeTicket(t.id, { actor: human.id, priority: 'urgent' });
    store.changeTicket(t.id, { actor: machine.id, assignee: human.id, status: 'needs your input' });
    // Same value again is not a change: no event, no version bump.
    const same = store.changeTicket(t.id, { actor: machine.id, status: 'needs your input' });
    assert.deepEqual(same.changed, []);

    const events = store.listEvents(t.id);
    assert.deepEqual(events.map((e) => [e.actor, e.field, e.from, e.to]), [
      [machine.id, 'created', null, 'queued'],
      [machine.id, 'status', 'queued', 'building'],
      [human.id, 'priority', null, 'urgent'],
      [machine.id, 'assignee', null, String(human.id)],
      [machine.id, 'status', 'building', 'needs your input'],
    ]);
    assert.ok(events.every((e) => /^\d{4}-\d\d-\d\dT/.test(e.at)));
    assert.equal(store.getTicket(t.id).version, 4);
  } finally { cleanup(); }
});

test('peopleFacts: last activity, joining date and open tickets per person, from what is stored, with nothing for a person who has none (SP-790)', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const quiet = store.createActor({ kind: 'human', name: 'Quiet' });
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    const a = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'a', status: 'queued', assignee: human.id });
    const b = store.fileTicket({ project: 'beta', actor: machine.id, name: 'b', status: 'queued', assignee: human.id });
    const done = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'c', status: 'queued', assignee: human.id });
    store.changeTicket(done.id, { actor: machine.id, status: 'live' });
    store.postComment({ ticket: a.id, author: human.id, body: 'mine' });
    const facts = store.peopleFacts();
    assert.deepEqual(facts.get(human.id).open, { alpha: 1, beta: 1 }, 'a Live ticket is not open');
    assert.equal(facts.get(human.id).lastActive, store.listComments(a.id)[0].createdAt);
    assert.equal(facts.get(human.id).joined, null, 'no link was used, so nothing is guessed');
    assert.equal(facts.get(quiet.id), undefined, 'a person with no activity has no facts at all');
    assert.ok(facts.get(machine.id).lastActive, 'machines are read too; the page never lists them');
    const link = store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: human.id });
    const { actor } = store.useLink({ token: link.token, password: 'a long password', name: 'New' });
    const joined = store.peopleFacts().get(actor.id);
    assert.equal(typeof joined.joined, 'string');
    assert.equal(joined.lastActive, null);
    assert.deepEqual(joined.open, {});
  } finally { cleanup(); }
});

test('comments come back oldest first, replies linked to their parent, and a parent from another ticket is refused', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    const u = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'y', status: 'queued' });
    const a = store.postComment({ ticket: t.id, author: machine.id, body: 'first' });
    const b = store.postComment({ ticket: t.id, author: human.id, body: 'second' });
    const reply = store.postComment({ ticket: t.id, author: machine.id, body: 'reply to first', parent: a.id });
    const list = store.listComments(t.id);
    assert.deepEqual(list.map((c) => c.body), ['first', 'second', 'reply to first']);
    assert.deepEqual(list.map((c) => c.parent), [null, null, a.id]);
    assert.equal(list[1].author, human.id);
    assert.equal(reply.ticket, t.id);
    assert.ok(list[0].createdAt < list[1].createdAt);
    assert.throws(() => store.postComment({ ticket: u.id, author: machine.id, body: 'x', parent: b.id }), { code: 'bad-parent' });
    assert.equal(store.listComments(u.id).length, 0);
  } finally { cleanup(); }
});

test('comments are append-only: the store has no way to edit or delete one', () => {
  const { store, cleanup } = fixture();
  try {
    const names = Object.keys(store);
    assert.ok(names.includes('postComment'));
    // importComment only appends too (with an original time); nothing edits or deletes.
    assert.deepEqual(names.filter((n) => /comment/i.test(n)).sort(), ['importComment', 'listComments', 'postComment']);
  } finally { cleanup(); }
});

test('an imported ticket keeps its original times and maps its old id; a second import of it writes nothing', () => {
  const { store, machine, cleanup } = fixture();
  try {
    const t = store.importTicket({
      source: 'clickup', sourceId: 'abc1', createdAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-02-01T00:00:00.000Z',
      project: 'alpha', actor: machine.id, name: 'Old', status: 'Live', priority: 'normal', loopNote: 'shipped',
    });
    assert.equal(t.id, 'AL-1');
    assert.equal(t.createdAt, '2026-01-02T03:04:05.000Z');
    assert.equal(t.updatedAt, '2026-02-01T00:00:00.000Z');
    assert.equal(t.loopNote, 'shipped');
    assert.equal(store.listEvents('AL-1')[0].at, '2026-01-02T03:04:05.000Z');
    assert.equal(store.importedId({ source: 'clickup', kind: 'ticket', sourceId: 'abc1' }), 'AL-1');
    assert.equal(store.importedId({ source: 'clickup', kind: 'ticket', sourceId: 'nope' }), null);
    assert.throws(() => store.importTicket({
      source: 'clickup', sourceId: 'abc1', createdAt: '2026-01-02T03:04:05.000Z',
      project: 'alpha', actor: machine.id, name: 'Old again', status: 'live',
    }), { code: 'already-imported' });
    assert.equal(store.listTickets('alpha').length, 1);
    // The refused attempt did not use up a number.
    assert.equal(store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Next', status: 'queued' }).id, 'AL-2');
    assert.throws(() => store.importTicket({
      source: 'clickup', sourceId: 'abc2', createdAt: 'not a date', project: 'alpha', actor: machine.id, name: 'x', status: 'queued',
    }), { code: 'bad-time' });
    assert.throws(() => store.importTicket({
      source: 'clickup', sourceId: 'abc3', createdAt: '2026-01-02T00:00:00Z', project: 'alpha', actor: machine.id, name: 'x', status: 'Doing',
    }), { code: 'unknown-status' });
    assert.equal(store.importedId({ source: 'clickup', kind: 'ticket', sourceId: 'abc3' }), null);
  } finally { cleanup(); }
});

test('imported comments and replies keep their times, bodies and parents, and map their old ids', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const t = store.importTicket({ source: 'clickup', sourceId: 't1', createdAt: '2026-01-01T00:00:00Z', project: 'alpha', actor: machine.id, name: 'T', status: 'queued' });
    const c = store.importComment({ source: 'clickup', sourceId: 'c1', createdAt: '2026-01-01T01:00:00Z', ticket: t.id, author: human.id, body: 'hi  \n' });
    const r = store.importComment({ source: 'clickup', sourceId: 'r1', createdAt: '2026-01-01T02:00:00Z', ticket: t.id, author: machine.id, body: 'reply', parent: c.id });
    assert.deepEqual(store.listComments(t.id).map((x) => [x.body, x.parent, x.createdAt]), [
      ['hi  \n', null, '2026-01-01T01:00:00.000Z'],
      ['reply', c.id, '2026-01-01T02:00:00.000Z'],
    ]);
    assert.equal(store.importedId({ source: 'clickup', kind: 'comment', sourceId: 'r1' }), r.id);
    assert.throws(() => store.importComment({ source: 'clickup', sourceId: 'c1', createdAt: '2026-01-01T01:00:00Z', ticket: t.id, author: human.id, body: 'again' }), { code: 'already-imported' });
    assert.equal(store.listComments(t.id).length, 2);
    assert.deepEqual(store.listImportedIds('clickup').map((m) => [m.kind, m.sourceId, m.newId]), [
      ['ticket', 't1', t.id], ['comment', 'c1', String(c.id)], ['comment', 'r1', String(r.id)],
    ]);
  } finally { cleanup(); }
});

test('an imported actor is created once and found again by its old id', () => {
  const { store, cleanup } = fixture();
  try {
    const a = store.importActor({ source: 'clickup', sourceId: 'user:9', kind: 'human', name: 'Someone' });
    const b = store.importActor({ source: 'clickup', sourceId: 'user:9', kind: 'human', name: 'Someone' });
    assert.deepEqual(a, b);
    assert.equal(store.importedId({ source: 'clickup', kind: 'actor', sourceId: 'user:9' }), a.id);
    assert.throws(() => store.importedId({ source: 'clickup', kind: 'project', sourceId: 'x' }), { code: 'bad-import' });
  } finally { cleanup(); }
});

test('imported actors have no sign-in token, and several can sit beside a signed-in one', () => {
  const { store, machine, cleanup } = fixture();
  try {
    const token = store.issueToken(machine.id);
    const a = store.importActor({ source: 'clickup', sourceId: 'user:1', kind: 'human', name: 'One' });
    const b = store.importActor({ source: 'clickup', sourceId: 'user:2', kind: 'machine', name: 'Two' });
    assert.notEqual(a.id, b.id);
    assert.equal(store.actorForToken(token).id, machine.id);
    assert.equal(store.actorForToken(''), null);
    assert.equal(store.actorForToken('not-a-token'), null);
  } finally { cleanup(); }
});

test('copying a ticket files a new one in the other project, in Requested, and leaves the original exactly as it was', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const t = store.fileTicket({
      project: 'alpha', actor: machine.id, name: 'Copy me', description: '## Goal\nKeep **this**.\n',
      status: 'building', priority: 'high', tags: ['tracker'], assignee: human.id, loopNote: 'note',
      type: 'fix', startedBy: 'client',
    });
    store.postComment({ ticket: t.id, author: machine.id, body: 'a comment that stays here' });
    const before = { ticket: store.getTicket(t.id), comments: store.listComments(t.id), events: store.listEvents(t.id) };

    const copy = store.cloneTicket(t.id, { project: 'beta', actor: human.id });
    assert.equal(copy.id, 'BE-1');
    assert.deepEqual(
      [copy.project, copy.name, copy.description, copy.status, copy.priority, copy.tags, copy.assignee, copy.loopNote, copy.version],
      ['beta', 'Copy me', '## Goal\nKeep **this**.\n', 'requested', 'high', ['tracker'], null, '', 1],
    );
    assert.deepEqual([copy.type, copy.startedBy, copy.outcome], ['fix', 'client', null], 'the copy keeps its type and who started it (SP-346)');
    assert.deepEqual(store.getTicket('BE-1'), copy, 'the copy reads back');
    assert.deepEqual(store.listComments('BE-1').map((c) => [c.author, c.body]), [[human.id, 'Copied from AL-1 in Alpha.']]);
    assert.deepEqual(store.listEvents('BE-1').map((e) => [e.field, e.to, e.actor]), [['created', 'requested', human.id]]);

    assert.deepEqual(store.getTicket(t.id), before.ticket, 'no field or version of the original changed');
    assert.deepEqual(store.listComments(t.id), before.comments);
    assert.deepEqual(store.listEvents(t.id), before.events);
  } finally { cleanup(); }
});

test('copying into the ticket\'s own project, an unknown project or from an unknown ticket is refused, and nothing is written', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Stay', status: 'queued' });
    assert.throws(() => store.cloneTicket('AL-1', { project: 'alpha', actor: human.id }), { code: 'same-project' });
    assert.throws(() => store.cloneTicket('AL-1', { project: 'gamma', actor: human.id }), { code: 'unknown-project' });
    assert.throws(() => store.cloneTicket('AL-9', { project: 'alpha', actor: human.id }), { code: 'unknown-ticket' });
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.throws(() => store.cloneTicket('AL-1', { project: 'beta', actor: 999 }), { code: 'unknown-actor' });
    assert.deepEqual(store.listTickets('alpha').map((t) => t.id), ['AL-1']);
    assert.deepEqual(store.listTickets('beta'), []);
    const next = store.fileTicket({ project: 'beta', actor: machine.id, name: 'b', status: 'queued' });
    assert.equal(next.id, 'BE-1', 'a refused copy used up no number');
  } finally { cleanup(); }
});

test('moving a ticket gives it the next id in the other project and takes every comment, event, file, tag and seen mark with it', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.fileTicket({ project: 'beta', actor: machine.id, name: 'already there', status: 'queued' });
    store.addTag({ project: 'alpha', name: 'chat', description: 'the team chat', actor: human.id });
    store.addTag({ project: 'beta', name: 'Shared', actor: human.id });
    const t = store.fileTicket({
      project: 'alpha', actor: machine.id, name: 'Team chat', description: 'All of it.',
      status: 'building', priority: 'high', tags: ['chat', 'shared'], assignee: human.id, loopNote: 'note',
      type: 'fix', startedBy: 'client',
    });
    const first = store.postComment({ ticket: t.id, author: human.id, body: 'first' });
    store.postComment({ ticket: t.id, author: machine.id, body: 'a reply', parent: first.id });
    store.changeTicket(t.id, { actor: machine.id, priority: 'urgent' });
    store.addAttachment({ ticket: t.id, name: 'a.txt', type: 'text/plain', bytes: Buffer.from('hello'), actor: human.id });
    store.markSeen({ actor: human.id, ticket: t.id });
    const topic = store.addTopic({ project: 'alpha', name: 'Chat', actor: human.id });
    store.changeTicket(t.id, { actor: machine.id, topics: [topic.id] });
    const before = { ticket: store.getTicket(t.id), comments: store.listComments(t.id), events: store.listEvents(t.id), files: store.listAttachments(t.id) };

    const moved = store.moveTicket(t.id, { project: 'beta', actor: human.id });
    assert.equal(moved.ticket.id, 'BE-2');
    assert.equal(moved.from, 'AL-1');
    assert.deepEqual(moved.droppedTopics, [topic.id], 'a topic belongs to its own project, so it stays behind and is named');
    assert.deepEqual(moved.addedTags, ['chat'], 'only the tag beta lacked is made there (Shared matches shared)');
    const read = store.getTicket('BE-2');
    assert.deepEqual(read, moved.ticket);
    assert.deepEqual(
      [read.project, read.number, read.name, read.description, read.status, read.priority, read.tags, read.assignee, read.loopNote, read.type, read.startedBy, read.createdAt],
      ['beta', 2, 'Team chat', 'All of it.', 'building', 'urgent', ['chat', 'shared'], human.id, 'note', 'fix', 'client', before.ticket.createdAt],
    );
    assert.equal(read.version, before.ticket.version + 1);
    assert.equal(store.getTicket('AL-1'), null, 'the old id holds no ticket');
    assert.equal(store.movedId('AL-1'), 'BE-2');
    assert.equal(store.movedId('AL-2'), null);

    assert.deepEqual(store.listComments('BE-2').map(({ ticket, ...c }) => c), before.comments.map(({ ticket, ...c }) => c), 'every comment, author, time and reply kept');
    assert.deepEqual(store.listAttachments('BE-2').map(({ ticket, ...f }) => f), before.files.map(({ ticket, ...f }) => f));
    const events = store.listEvents('BE-2');
    assert.deepEqual(events.slice(0, -1).map(({ ticket, ...e }) => e), before.events.map(({ ticket, ...e }) => e), 'the history is kept');
    assert.deepEqual([events.at(-1).field, events.at(-1).from, events.at(-1).to, events.at(-1).actor], ['moved', 'AL-1', 'BE-2', human.id]);
    assert.equal(store.listTags('beta').find((x) => x.name === 'chat').description, 'the team chat');
    assert.deepEqual(store.listTickets('alpha'), []);
    assert.equal(store.fileTicket({ project: 'alpha', actor: machine.id, name: 'n', status: 'queued' }).id, 'AL-2', 'the old number is never given out again');

    const third = store.createProject({ slug: 'gamma', name: 'Gamma', prefix: 'GA' });
    assert.equal(third.slug, 'gamma');
    const again = store.moveTicket('BE-2', { project: 'gamma', actor: machine.id });
    assert.equal(again.ticket.id, 'GA-1');
    assert.equal(store.movedId('AL-1'), 'GA-1', 'the first old id follows the second move');
    assert.equal(store.movedId('BE-2'), 'GA-1');
    assert.equal(store.listComments('GA-1').length, 2);
  } finally { cleanup(); }
});

test('an imported ticket that moves keeps its old ClickUp id leading to it', () => {
  const { store, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.importTicket({ source: 'clickup', sourceId: '86abc', createdAt: '2026-10-01T00:00:00.000Z', project: 'alpha', actor: machine.id, name: 'Old', status: 'queued' });
    store.moveTicket('AL-1', { project: 'beta', actor: machine.id });
    assert.equal(store.importedId({ source: 'clickup', kind: 'ticket', sourceId: '86abc' }), 'BE-1');
  } finally { cleanup(); }
});

test('moving into the same project, into one the actor cannot change, or as a viewer is refused, and nothing changes', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Stay', status: 'queued', tags: ['x'] });
    store.postComment({ ticket: t.id, author: machine.id, body: 'kept' });
    const before = { ticket: store.getTicket(t.id), comments: store.listComments(t.id), events: store.listEvents(t.id) };
    const member = store.createActor({ kind: 'human', name: 'Member' });
    store.addMember({ project: 'alpha', actor: member.id, by: human.id });

    assert.throws(() => store.moveTicket(t.id, { project: 'alpha', actor: human.id }), { code: 'same-project' });
    assert.throws(() => store.moveTicket(t.id, { project: 'gamma', actor: human.id }), { code: 'unknown-project' });
    assert.throws(() => store.moveTicket('AL-9', { project: 'beta', actor: human.id }), { code: 'unknown-ticket' });
    assert.throws(() => store.moveTicket(t.id, { project: 'beta', actor: 999 }), { code: 'unknown-actor' });
    assert.throws(() => store.moveTicket(t.id, { project: 'beta', actor: member.id }), { code: 'cannot-edit' }, 'not a member of beta');
    store.addMember({ project: 'beta', actor: member.id, by: human.id });
    store.setRole({ actor: member.id, role: 'viewer', by: human.id });
    assert.throws(() => store.moveTicket(t.id, { project: 'beta', actor: member.id }), { code: 'cannot-edit' }, 'a viewer changes no ticket');

    assert.deepEqual(store.getTicket(t.id), before.ticket);
    assert.deepEqual(store.listComments(t.id), before.comments);
    assert.deepEqual(store.listEvents(t.id), before.events);
    assert.equal(store.movedId(t.id), null);
    assert.deepEqual(store.listTags('beta'), []);
    assert.equal(store.fileTicket({ project: 'beta', actor: machine.id, name: 'b', status: 'queued' }).id, 'BE-1', 'a refused move used up no number');

    store.setRole({ actor: member.id, role: 'contributor', by: human.id });
    assert.equal(store.moveTicket(t.id, { project: 'beta', actor: member.id }).ticket.id, 'BE-2', 'a contributor on both projects may move it');
  } finally { cleanup(); }
});

test('listing filters by status, and "open only" drops Live tickets', () => {
  const { store, machine, cleanup } = fixture();
  try {
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'a', status: 'queued' });
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'b', status: 'in review' });
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'c', status: 'live' });
    assert.deepEqual(store.listTickets('alpha').map((t) => t.name), ['a', 'b', 'c']);
    assert.deepEqual(store.listTickets('alpha', { open: true }).map((t) => t.name), ['a', 'b']);
    assert.deepEqual(store.listTickets('alpha', { status: 'In review' }).map((t) => t.name), ['b']);
    assert.deepEqual(store.listTickets('alpha', { status: 'live', open: true }), []);
  } finally { cleanup(); }
});

test('a failed write throws and leaves nothing behind', () => {
  const { store, machine, cleanup } = fixture();
  try {
    assert.throws(() => store.fileTicket({ project: 'nope', actor: machine.id, name: 'x', status: 'queued' }), { code: 'unknown-project' });
    assert.throws(() => store.fileTicket({ project: 'alpha', actor: 999, name: 'x', status: 'queued' }), { code: 'unknown-actor' });
    assert.throws(() => store.changeTicket('AL-404', { actor: machine.id, status: 'building' }), { code: 'unknown-ticket' });
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    assert.equal(t.id, 'AL-1', 'a refused filing must not use up a number');
    assert.throws(() => store.changeTicket(t.id, { actor: machine.id, status: 'building', assignee: 999 }), { code: 'unknown-actor' });
    assert.throws(() => store.changeTicket(t.id, { actor: machine.id, version: 7 }), { code: 'bad-field' });
    assert.throws(() => store.postComment({ ticket: t.id, author: machine.id, body: '  ' }), { code: 'missing' });
    assert.equal(store.getTicket(t.id).version, 1);
    assert.equal(store.getTicket(t.id).status, 'queued');
    assert.equal(store.listEvents(t.id).length, 1);
  } finally { cleanup(); }
});

test('the store hard-codes no project: no names, ids or ticket prefixes in its source', () => {
  const source = readFileSync(new URL('./store.mjs', import.meta.url), 'utf8');
  for (const word of [/starcaster/i, /wavecenter/i, /spirality/i, /\bSP-/, /\bSC-/, /\bWC-/, /\b9014\d{8}\b/, /86b[a-z0-9]{6}/]) {
    assert.doesNotMatch(source, word);
  }
});

test('a token is issued once, finds its actor, and only its hash is stored', () => {
  const { dir, path, store, machine, human } = fixture();
  try {
    const token = store.issueToken(machine.id);
    assert.match(token, /^[A-Za-z0-9_-]{40,}$/);
    assert.deepEqual(store.actorForToken(token), machine);
    assert.equal(store.actorForToken('not-a-token'), null);
    assert.equal(store.actorForToken(''), null);
    assert.equal(store.actorForToken(undefined), null);
    assert.equal(store.actorForToken(store.issueToken(human.id))?.id, human.id);

    // A new token replaces the old one.
    const second = store.issueToken(machine.id);
    assert.equal(store.actorForToken(token), null);
    assert.equal(store.actorForToken(second)?.id, machine.id);

    // The database file holds the hash, never the token.
    store.close();
    const raw = readFileSync(path).toString('latin1') + (() => {
      try { return readFileSync(`${path}-wal`).toString('latin1'); } catch { return ''; }
    })();
    assert.ok(!raw.includes(second));
    assert.ok(raw.includes(createHash('sha256').update(second).digest('hex')));
    const again = openStore(path);
    try {
      assert.equal(again.actorForToken(second)?.id, machine.id);
      assert.throws(() => again.issueToken(999), { code: 'unknown-actor' });
    } finally { again.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a revoked token signs in as nobody, and the actor can be given a new one', () => {
  const { dir, store, machine, human } = fixture();
  try {
    const token = store.issueToken(machine.id);
    const other = store.issueToken(human.id);
    store.revokeToken(machine.id);
    assert.equal(store.actorForToken(token), null);
    assert.equal(store.actorForToken(other)?.id, human.id);
    assert.throws(() => store.revokeToken(999), { code: 'unknown-actor' });
    assert.equal(store.actorForToken(store.issueToken(machine.id))?.id, machine.id);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a database made before actors had tokens gains the column, and its rows survive', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE actors (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('human', 'machine')), name TEXT NOT NULL)");
    old.exec("INSERT INTO actors (kind, name) VALUES ('machine', 'Old loop')");
    old.close();
    const store = openStore(path);
    try {
      const token = store.issueToken(1);
      assert.deepEqual(store.actorForToken(token), { id: 1, kind: 'machine', name: 'Old loop' });
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a machine marked as a site keeps its https page address; a person, a plain-http address or a bad one is refused, and nothing is made', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const site = store.createActor({ kind: 'machine', name: 'StarCaster page', siteUrl: ' https://starcaster.example/spirality ' });
    const local = store.createActor({ kind: 'machine', name: 'Local page', siteUrl: 'http://localhost:3000/spirality' });
    assert.equal(store.siteUrlOf(site.id), 'https://starcaster.example/spirality');
    assert.equal(store.siteUrlOf(local.id), 'http://localhost:3000/spirality');
    assert.equal(store.siteUrlOf(machine.id), null, 'a loop is not a site');
    assert.equal(store.siteUrlOf(human.id), null);
    assert.equal(store.siteUrlOf(999), null);
    assert.equal(store.siteUrlOf('1'), null);
    assert.deepEqual(store.listSites(), [
      { id: site.id, name: 'StarCaster page', url: 'https://starcaster.example/spirality' },
      { id: local.id, name: 'Local page', url: 'http://localhost:3000/spirality' },
    ]);
    assert.deepEqual(store.getActor(site.id), { id: site.id, kind: 'machine', name: 'StarCaster page' }, 'an actor reads back as before');
    const count = store.listActors().length;
    for (const [kind, siteUrl, code] of [
      ['human', 'https://starcaster.example/x', 'bad-actor'],
      ['machine', 'http://starcaster.example/x', 'bad-site-url'],
      ['machine', 'http://127.0.0.1:3000/x', 'bad-site-url'],
      ['machine', 'ftp://starcaster.example/x', 'bad-site-url'],
      ['machine', 'https://starcaster.example/x#top', 'bad-site-url'],
      ['machine', 'https://user:pw@starcaster.example/x', 'bad-site-url'],
      ['machine', 'not an address', 'bad-site-url'],
      ['machine', '', 'bad-site-url'],
    ]) {
      assert.throws(() => store.createActor({ kind, name: 'x', siteUrl }), (err) => err instanceof StoreError && err.code === code, `${kind} ${siteUrl}`);
    }
    assert.equal(store.listActors().length, count, 'a refused site makes no actor');
  } finally { cleanup(); }
});

test('a database made before sites gains the site column empty, and its actors survive', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE actors (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('human', 'machine')), name TEXT NOT NULL, token_hash TEXT, email TEXT, password_hash TEXT)");
    old.exec("INSERT INTO actors (kind, name) VALUES ('machine', 'Old loop')");
    old.close();
    const store = openStore(path);
    try {
      assert.equal(store.siteUrlOf(1), null);
      assert.deepEqual(store.listSites(), []);
      const site = store.createActor({ kind: 'machine', name: 'Site', siteUrl: 'https://site.example/p' });
      assert.equal(store.siteUrlOf(site.id), 'https://site.example/p');
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a Requested or Queued ticket is deleted with its comments and events; nothing of it reads back', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    for (const status of ['requested', 'queued']) {
      const keep = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'kept', status });
      store.postComment({ ticket: keep.id, author: human.id, body: 'stays' });
      const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: `gone ${status}`, status });
      const a = store.postComment({ ticket: t.id, author: human.id, body: 'first' });
      store.postComment({ ticket: t.id, author: machine.id, body: 'reply', parent: a.id });
      store.changeTicket(t.id, { actor: human.id, priority: 'high' });

      assert.deepEqual(store.deleteTicket(t.id, { actor: human.id }), { id: t.id, status });
      assert.equal(store.getTicket(t.id), null);
      assert.deepEqual(store.listComments(t.id), []);
      assert.deepEqual(store.listEvents(t.id), []);
      // Its neighbour is untouched.
      assert.equal(store.getTicket(keep.id).name, 'kept');
      assert.equal(store.listComments(keep.id).length, 1);
      assert.equal(store.listEvents(keep.id).length, 1);
    }
  } finally { cleanup(); }
});

test('a started ticket, in any of the other six statuses, is refused with not-deletable naming its status, and all of it stays', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    for (const status of STATUSES.filter((s) => !['requested', 'queued'].includes(s))) {
      const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: status, status });
      store.postComment({ ticket: t.id, author: human.id, body: 'note' });
      assert.throws(() => store.deleteTicket(t.id, { actor: human.id }),
        (err) => err instanceof StoreError && err.code === 'not-deletable' && err.status === status
          && err.message.includes(`"${status}"`), status);
      assert.equal(store.getTicket(t.id).status, status);
      assert.equal(store.listComments(t.id).length, 1);
      assert.equal(store.listEvents(t.id).length, 1);
    }
    assert.throws(() => store.deleteTicket('AL-99', { actor: human.id }), { code: 'unknown-ticket' });
    const q = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'q', status: 'queued' });
    assert.throws(() => store.deleteTicket(q.id, { actor: 999 }), { code: 'unknown-actor' });
    assert.equal(store.getTicket(q.id).status, 'queued');
  } finally { cleanup(); }
});

test('the check and the delete are one transaction: a ticket claimed after the caller read it Queued is refused', () => {
  const { path, store, human, machine, cleanup } = fixture();
  const loop = openStore(path);
  try {
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    assert.equal(store.getTicket(t.id).status, 'queued'); // the caller's read
    assert.ok(loop.changeTicket(t.id, { actor: machine.id, ifStatus: 'queued', status: 'building' }).ok);
    assert.throws(() => store.deleteTicket(t.id, { actor: human.id }), { code: 'not-deletable', status: 'building' });
    assert.equal(store.getTicket(t.id).status, 'building');
    // And the other way round: a delete that wins leaves the claim nothing to find.
    const u = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'y', status: 'queued' });
    store.deleteTicket(u.id, { actor: human.id });
    assert.throws(() => loop.changeTicket(u.id, { actor: machine.id, ifStatus: 'queued', status: 'building' }), { code: 'unknown-ticket' });
  } finally { loop.close(); cleanup(); }
});

test('a delete and a claim racing in two threads: exactly one wins, never half of each', async () => {
  const { path, store, human, machine, cleanup } = fixture();
  try {
    const storeUrl = new URL('./store.mjs', import.meta.url).href;
    const source = `
      import { workerData, parentPort } from 'node:worker_threads';
      const { openStore } = await import(workerData.storeUrl);
      const s = openStore(workerData.path);
      Atomics.wait(new Int32Array(workerData.gate), 0, 0);
      let ok;
      try {
        ok = workerData.op === 'delete'
          ? Boolean(s.deleteTicket(workerData.id, { actor: workerData.actor }))
          : s.changeTicket(workerData.id, { actor: workerData.actor, ifStatus: 'queued', status: 'building' }).ok;
      } catch (err) {
        ok = false;
        if (!['not-deletable', 'unknown-ticket'].includes(err.code)) throw err;
      }
      s.close();
      parentPort.postMessage(ok);
    `;
    for (let round = 0; round < 4; round++) {
      const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: `race ${round}`, status: 'queued' });
      const gate = new SharedArrayBuffer(4);
      const ops = [['delete', human.id], ['claim', machine.id]];
      const results = ops.map(([op, actor]) => new Promise((resolve, reject) => {
        const w = new Worker(source, { eval: true, type: 'module', workerData: { storeUrl, path, id: t.id, actor, op, gate } });
        w.once('message', resolve);
        w.once('error', reject);
      }));
      await new Promise((r) => setTimeout(r, 200));
      Atomics.store(new Int32Array(gate), 0, 1);
      Atomics.notify(new Int32Array(gate), 0);
      const [deleted, claimed] = await Promise.all(results);
      assert.equal(Number(deleted) + Number(claimed), 1, `round ${round}`);
      const after = store.getTicket(t.id);
      if (deleted) {
        assert.equal(after, null);
        assert.deepEqual(store.listEvents(t.id), []);
      } else {
        assert.equal(after.status, 'building');
        assert.equal(store.listEvents(t.id).length, 2);
      }
    }
  } finally { cleanup(); }
});

test('deleting an imported ticket keeps its map rows, so the import cannot file it again', () => {
  const { store, human, cleanup } = fixture();
  try {
    const t = store.importTicket({
      source: 'old', sourceId: 'x1', createdAt: '2026-01-01T00:00:00Z',
      project: 'alpha', actor: human.id, name: 'imported', status: 'queued',
    });
    store.importComment({ source: 'old', sourceId: 'c1', createdAt: '2026-01-02T00:00:00Z', ticket: t.id, author: human.id, body: 'hi' });
    store.deleteTicket(t.id, { actor: human.id });
    assert.equal(store.importedId({ source: 'old', kind: 'ticket', sourceId: 'x1' }), t.id);
    assert.equal(typeof store.importedId({ source: 'old', kind: 'comment', sourceId: 'c1' }), 'number');
    assert.throws(() => store.importTicket({
      source: 'old', sourceId: 'x1', createdAt: '2026-01-01T00:00:00Z',
      project: 'alpha', actor: human.id, name: 'imported', status: 'queued',
    }), { code: 'already-imported' });
    assert.equal(store.listTickets('alpha').length, 0);
  } finally { cleanup(); }
});

test('a project keeps its web address, logo and owner, and reads them back; none given is null', () => {
  const { store, human, cleanup } = fixture();
  try {
    assert.deepEqual(store.getProject('alpha'), { slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id, url: null, logo: null, owner: null, repo: null, alertEmail: null, alertPhone: null, overview: null, handOverEmail: false, supabaseUrl: null });
    const made = store.createProject({
      slug: 'beta', name: 'Beta', prefix: 'BE',
      url: 'https://beta.example', logo: 'https://beta.example/logo.png', owner: human.id,
    });
    assert.deepEqual(made, {
      slug: 'beta', name: 'Beta', prefix: 'BE', operator: null,
      url: 'https://beta.example', logo: 'https://beta.example/logo.png', owner: human.id, repo: null,
      alertEmail: null, alertPhone: null, overview: null, handOverEmail: false, supabaseUrl: null,
    });
    assert.deepEqual(store.getProject('beta'), made);
    assert.deepEqual(store.listProjects().map((p) => p.slug), ['alpha', 'beta']);
    assert.equal(store.createProject({ slug: 'gamma', name: 'G', prefix: 'GA', url: '', logo: '' }).url, null, 'an empty address is none');
  } finally { cleanup(); }
});

test('a project\'s owner must be a person, and its addresses must be http(s); a refusal writes nothing', () => {
  const { store, machine, cleanup } = fixture();
  try {
    for (const [fields, code] of [
      [{ owner: machine.id }, 'bad-owner'],
      [{ owner: 999 }, 'unknown-actor'],
      [{ url: 'javascript:alert(1)' }, 'bad-address'],
      [{ logo: 'data:image/png;base64,AAAA' }, 'bad-address'],
      [{ url: 'not an address' }, 'bad-address'],
      [{ slug: 'alpha' }, 'duplicate-project'],
      [{ prefix: 'AL' }, 'duplicate-project'],
      [{ name: '' }, 'missing'],
    ]) {
      assert.throws(() => store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', ...fields }), { code }, JSON.stringify(fields));
    }
    assert.deepEqual(store.listProjects().map((p) => p.slug), ['alpha']);
  } finally { cleanup(); }
});

test('updateProject changes only the name, web address, logo and owner it is given, and reads them back', () => {
  const { store, human, cleanup } = fixture();
  try {
    const changed = store.updateProject('alpha', { name: 'Alpha Two', url: 'https://alpha.example', owner: human.id });
    assert.deepEqual(changed, {
      slug: 'alpha', name: 'Alpha Two', prefix: 'AL', operator: human.id,
      url: 'https://alpha.example', logo: null, owner: human.id, repo: null,
      alertEmail: null, alertPhone: null, overview: null, handOverEmail: false, supabaseUrl: null,
    });
    assert.deepEqual(store.getProject('alpha'), changed);
    // Only what is given changes; an empty address and a null owner are none.
    assert.deepEqual(store.updateProject('alpha', { logo: 'https://alpha.example/l.png' }).url, 'https://alpha.example');
    const cleared = store.updateProject('alpha', { url: '', logo: '', owner: null });
    assert.deepEqual([cleared.name, cleared.url, cleared.logo, cleared.owner], ['Alpha Two', null, null, null]);
    // Tickets keep their ids and their project.
    const t = store.fileTicket({ project: 'alpha', actor: human.id, name: 'x', status: 'queued' });
    store.updateProject('alpha', { name: 'Alpha Three' });
    assert.deepEqual([store.getTicket(t.id).id, store.getTicket(t.id).project], ['AL-1', 'alpha']);
  } finally { cleanup(); }
});

test('updateProject refuses a new slug, prefix or operator, a machine owner, a bad address or an empty name, and writes nothing', () => {
  const { store, machine, cleanup } = fixture();
  try {
    const before = store.getProject('alpha');
    for (const [changes, code] of [
      [{ slug: 'beta' }, 'not-changeable'],
      [{ prefix: 'BE' }, 'not-changeable'],
      [{ operator: machine.id }, 'not-changeable'],
      [{ name: 'Fine', prefix: 'BE' }, 'not-changeable'],
      [{ owner: machine.id }, 'bad-owner'],
      [{ owner: 999 }, 'unknown-actor'],
      [{ url: 'javascript:alert(1)' }, 'bad-address'],
      [{ logo: 'not an address' }, 'bad-address'],
      [{ name: '' }, 'missing'],
      [{ name: '   ' }, 'missing'],
    ]) {
      assert.throws(() => store.updateProject('alpha', changes), { code }, JSON.stringify(changes));
      assert.deepEqual(store.getProject('alpha'), before, JSON.stringify(changes));
    }
    assert.throws(() => store.updateProject('nope', { name: 'x' }), { code: 'unknown-project' });
  } finally { cleanup(); }
});

test('saveNextSuggestions keeps a project\'s finished next-tasks runs and reads the latest back; deleting the project removes it', () => {
  const { store, cleanup } = fixture();
  try {
    assert.equal(store.nextSuggestions('alpha'), null);
    const list = [{ title: 'Add x', description: 'd', why: 'w' }];
    assert.deepEqual(store.saveNextSuggestions({ project: 'alpha', state: 'done', suggestions: list, at: '2026-11-13T20:00:00.000Z' }),
      { id: 1, state: 'done', suggestions: list, message: null, at: '2026-11-13T20:00:00.000Z' });
    store.saveNextSuggestions({ project: 'alpha', state: 'failed', message: 'Claude gave 2 suggestions.', at: '2026-11-13T21:00:00.000Z' });
    assert.deepEqual(store.nextSuggestions('alpha'), { id: 2, state: 'failed', suggestions: null, message: 'Claude gave 2 suggestions.', at: '2026-11-13T21:00:00.000Z' });
    // Refused, nothing written: a state that is not finished, a done run with no list, a failure with no message, an unknown project.
    assert.throws(() => store.saveNextSuggestions({ project: 'alpha', state: 'running' }), { code: 'bad-field' });
    assert.throws(() => store.saveNextSuggestions({ project: 'alpha', state: 'done' }), { code: 'bad-field' });
    assert.throws(() => store.saveNextSuggestions({ project: 'alpha', state: 'failed' }));
    assert.throws(() => store.saveNextSuggestions({ project: 'nope', state: 'done', suggestions: list }), { code: 'unknown-project' });
    assert.equal(store.nextSuggestions('alpha').state, 'failed');

    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.saveNextSuggestions({ project: 'beta', state: 'done', suggestions: list });
    store.deleteProject('beta');
    assert.equal(store.nextSuggestions('beta'), null);
  } finally { cleanup(); }
});

test('saveNextSuggestions keeps a map run\'s map, read back after the store is reopened, and a later task run replaces it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-map-'));
  const path = join(dir, 'tracker.db');
  let store = openStore(path);
  try {
    store.createProject({ slug: 'alpha', prefix: 'AL', name: 'Alpha' });
    const map = { title: 'A map', summary: '', have: [], missing: [{ name: 'Backups', why: '', from: '' }], order: ['Backups'], planNote: '' };
    store.saveNextSuggestions({ project: 'alpha', state: 'done', shape: 'map', map, at: '2026-12-10T20:00:00.000Z' });
    assert.throws(() => store.saveNextSuggestions({ project: 'alpha', state: 'done', shape: 'map' }), { code: 'bad-field' });
    store.close();
    store = openStore(path);
    assert.deepEqual(store.nextSuggestions('alpha'), { id: 1, state: 'done', suggestions: null, message: null, at: '2026-12-10T20:00:00.000Z', shape: 'map', map });
    store.saveNextSuggestions({ project: 'alpha', state: 'done', suggestions: [{ title: 'One' }] });
    assert.ok(!('map' in store.nextSuggestions('alpha')) && !('shape' in store.nextSuggestions('alpha')));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the newest 50 next-tasks runs per project are kept, newest first; the 51st drops the oldest and another project keeps its own', () => {
  const { store, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.saveNextSuggestions({ project: 'beta', state: 'done', suggestions: [{ title: 'Beta one' }] });
    for (let n = 1; n <= 3; n++) store.saveNextSuggestions({ project: 'alpha', state: 'done', suggestions: [{ title: `Run ${n}` }], type: 'Fix', guidance: `g${n}` });
    assert.deepEqual(store.suggestRuns('alpha').map((r) => [r.suggestions[0].title, r.type, r.guidance]), [['Run 3', 'Fix', 'g3'], ['Run 2', 'Fix', 'g2'], ['Run 1', 'Fix', 'g1']]);
    assert.equal(store.nextSuggestions('alpha').suggestions[0].title, 'Run 3');
    for (let n = 4; n <= 51; n++) store.saveNextSuggestions({ project: 'alpha', state: 'failed', message: `Run ${n}` });
    const runs = store.suggestRuns('alpha');
    assert.equal(runs.length, 50);
    assert.equal(runs[0].message, 'Run 51');
    assert.equal(runs.at(-1).suggestions[0].title, 'Run 2', 'the oldest was dropped');
    assert.equal(store.suggestRuns('beta').length, 1);
  } finally { cleanup(); }
});

test('a ticket filed from suggestions carries the run and places, the run records the ticket, and a bad run or place files nothing', () => {
  const { store, human, cleanup } = fixture();
  try {
    const list = [{ title: 'A' }, { title: 'B' }, { title: 'C' }];
    const run = store.saveNextSuggestions({ project: 'alpha', state: 'done', suggestions: list, at: '2026-12-10T20:00:00.000Z' }).id;
    const file = (name, suggestion) => store.fileTicket({ project: 'alpha', actor: human.id, name, status: 'requested', ...(suggestion ? { suggestion } : {}) });
    const a = file('A', { run, places: [1] });
    const c = file('C', { run, places: [3] });
    assert.deepEqual(a.suggestion, { run, at: '2026-12-10T20:00:00.000Z', places: [1] });
    assert.deepEqual(store.getTicket(c.id).suggestion.places, [3]);
    assert.deepEqual(store.suggestRuns('alpha')[0].suggestions.map((s) => s.ticket), [a.id, null, c.id]);
    assert.ok(!('suggestion' in file('By hand')), 'a ticket filed any other way has no mark');

    const failed = store.saveNextSuggestions({ project: 'alpha', state: 'failed', message: 'no' }).id;
    const before = store.listTickets('alpha').length;
    for (const bad of [{ run: 999, places: [1] }, { run, places: [4] }, { run, places: [0] }, { run, places: [] }, { run, places: [1, 1] }, { run: String(run), places: [1] }, { run: failed, places: [1] }]) {
      assert.throws(() => file('Bad', bad), { code: 'bad-suggestion' }, JSON.stringify(bad));
    }
    assert.equal(store.listTickets('alpha').length, before);

    // A move takes the mark along, and the run answers the id the ticket has now.
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', owner: human.id });
    const moved = store.moveTicket(a.id, { project: 'beta', actor: human.id }).ticket;
    assert.deepEqual(moved.suggestion.places, [1]);
    assert.equal(store.suggestRuns('alpha')[1].suggestions[0].ticket, moved.id);
  } finally { cleanup(); }
});

test('a database with the old one-row next_suggestions table opens with that row as its one kept run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-old-runs-'));
  const path = join(dir, 'tracker.db');
  let store = openStore(path);
  try {
    store.createProject({ slug: 'alpha', prefix: 'AL', name: 'Alpha' });
    store.close();
    const old = new DatabaseSync(path);
    old.exec('DROP TABLE next_suggestion_runs; CREATE TABLE next_suggestions (project TEXT PRIMARY KEY, state TEXT NOT NULL, suggestions TEXT, message TEXT, at TEXT NOT NULL)');
    old.prepare('INSERT INTO next_suggestions VALUES (?, ?, ?, ?, ?)').run('alpha', 'done', '[{"title":"Kept"}]', null, '2026-11-13T20:00:00.000Z');
    old.close();
    for (let opened = 0; opened < 2; opened++) {
      store = openStore(path);
      assert.deepEqual(store.suggestRuns('alpha'), [{ id: 1, state: 'done', suggestions: [{ title: 'Kept', ticket: null }], message: null, at: '2026-11-13T20:00:00.000Z' }]);
      store.close();
    }
    store = openStore(path);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deleteProject takes the project\'s Tasks by Day annotations with it, and leaves the all-projects ones', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.addDayAnnotation({ project: 'beta', date: '2026-12-14', body: 'beta day', author: human.id });
    store.addDayAnnotation({ project: null, date: '2026-12-14', body: 'every project', author: human.id });
    store.deleteProject('beta');
    assert.deepEqual(store.listDayAnnotations().map((n) => n.body), ['every project']);
  } finally { cleanup(); }
});

test('deleteProject removes a project with no tickets, and refuses one with tickets, naming how many, removing nothing', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.deleteProject('beta'), { slug: 'beta', prefix: 'BE' });
    assert.equal(store.getProject('beta'), null);
    assert.deepEqual(store.listProjects().map((p) => p.slug), ['alpha']);
    assert.throws(() => store.deleteProject('beta'), { code: 'unknown-project' });

    // One ticket, then two: refused both times, the project and its tickets untouched. Live ones count too.
    store.fileTicket({ project: 'alpha', actor: human.id, name: 'x', status: 'queued' });
    assert.throws(() => store.deleteProject('alpha'), { code: 'has-tickets', message: 'AL has 1 ticket; a project with tickets cannot be deleted.', tickets: 1 });
    store.fileTicket({ project: 'alpha', actor: human.id, name: 'y', status: 'live' });
    assert.throws(() => store.deleteProject('alpha'), { code: 'has-tickets', message: 'AL has 2 tickets; a project with tickets cannot be deleted.', tickets: 2 });
    assert.equal(store.getProject('alpha').name, 'Alpha');
    assert.equal(store.listTickets('alpha').length, 2);

    // A deleted project's slug and prefix are free again.
    store.createProject({ slug: 'beta', name: 'Beta again', prefix: 'BE' });
    assert.equal(store.getProject('beta').name, 'Beta again');
  } finally { cleanup(); }
});

test('a project keeps its GitHub repository as owner/name: a github.com address is saved the same way, set, changed and cleared, and read back', () => {
  const { store, cleanup } = fixture();
  try {
    assert.equal(store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', repo: 'my-org/my-app' }).repo, 'my-org/my-app');
    assert.equal(store.getProject('beta').repo, 'my-org/my-app');
    for (const pasted of ['https://github.com/my-org/my.app', 'https://github.com/my-org/my.app/', 'https://github.com/my-org/my.app.git', 'HTTPS://GitHub.com/my-org/my.app']) {
      assert.equal(store.updateProject('beta', { repo: pasted }).repo, 'my-org/my.app', pasted);
    }
    assert.equal(store.getProject('beta').repo, 'my-org/my.app');
    assert.equal(store.updateProject('beta', { name: 'Beta Two' }).repo, 'my-org/my.app', 'only what is given changes');
    assert.equal(store.updateProject('beta', { repo: '' }).repo, null, 'an empty box is none');
    assert.equal(store.updateProject('beta', { repo: 'my-org/again' }).repo, 'my-org/again');
    assert.equal(store.updateProject('beta', { repo: null }).repo, null);
    assert.equal(store.createProject({ slug: 'gamma', name: 'G', prefix: 'GA', repo: '' }).repo, null);
  } finally { cleanup(); }
});

test("a project's alert email and phone are set, kept across a reopen and cleared; a phone is saved without a person's spaces, dashes and brackets", () => {
  const { dir, path, store } = fixture();
  try {
    const made = store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', alertEmail: 'beta@example.com', alertPhone: '+1 (801) 555-0123' });
    assert.deepEqual([made.alertEmail, made.alertPhone], ['beta@example.com', '+18015550123']);
    assert.equal(store.updateProject('beta', { alertPhone: '+44 20 7946 0000' }).alertPhone, '+442079460000');
    assert.equal(store.updateProject('beta', { name: 'Beta Two' }).alertEmail, 'beta@example.com', 'only what is given changes');
    store.close();
    const reopened = openStore(path);
    try {
      assert.deepEqual([reopened.getProject('beta').alertEmail, reopened.getProject('beta').alertPhone], ['beta@example.com', '+442079460000']);
      const cleared = reopened.updateProject('beta', { alertEmail: '', alertPhone: null });
      assert.deepEqual([cleared.alertEmail, cleared.alertPhone], [null, null]);
      assert.deepEqual([reopened.getProject('alpha').alertEmail, reopened.getProject('alpha').alertPhone], [null, null], 'none by default');
      for (const [changes, code] of [
        [{ alertEmail: 'name.example.com' }, 'bad-alert-email'],
        [{ alertEmail: 'a@b@example.com' }, 'bad-alert-email'],
        [{ alertEmail: 'name@example' }, 'bad-alert-email'],
        [{ alertEmail: 'name@.com' }, 'bad-alert-email'],
        [{ alertEmail: 42 }, 'bad-alert-email'],
        [{ alertPhone: '801555012' }, 'bad-alert-phone'],
        [{ alertPhone: '+1234567' }, 'bad-alert-phone'],
        [{ alertPhone: '+1234567890123456' }, 'bad-alert-phone'],
        [{ alertPhone: '+1 555 abc 0100' }, 'bad-alert-phone'],
      ]) {
        assert.throws(() => reopened.updateProject('beta', changes), { code }, JSON.stringify(changes));
        assert.throws(() => reopened.createProject({ slug: 'gamma', name: 'G', prefix: 'GA', ...changes }), { code }, JSON.stringify(changes));
      }
      assert.equal(reopened.getProject('gamma'), null, 'nothing was made');
      assert.deepEqual([reopened.getProject('beta').alertEmail, reopened.getProject('beta').alertPhone], [null, null], 'nothing was written');
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a project's overview is none by default, is set, kept across a reopen and cleared; text only, and not too long", () => {
  const { dir, path, store } = fixture();
  try {
    assert.equal(store.getProject('alpha').overview, null, 'none by default');
    const words = 'Our **loop**.\n\nSee [the repo](https://github.com/).';
    assert.equal(store.updateProject('alpha', { overview: words }).overview, words, 'saved as typed');
    assert.equal(store.updateProject('alpha', { name: 'Alpha Two' }).overview, words, 'only what is given changes');
    store.close();
    const reopened = openStore(path);
    try {
      assert.equal(reopened.getProject('alpha').overview, words);
      for (const [overview, code] of [[42, 'bad-overview'], [{ text: 'x' }, 'bad-overview'], ['x'.repeat(OVERVIEW_MAX + 1), 'bad-overview']]) {
        assert.throws(() => reopened.updateProject('alpha', { overview }), { code }, String(overview).slice(0, 20));
      }
      assert.equal(reopened.getProject('alpha').overview, words, 'a refusal writes nothing');
      assert.equal(reopened.updateProject('alpha', { overview: 'x'.repeat(OVERVIEW_MAX) }).overview.length, OVERVIEW_MAX, 'the longest one is kept');
      assert.equal(reopened.updateProject('alpha', { overview: '  \n ' }).overview, null, 'only spaces is none');
      reopened.updateProject('alpha', { overview: words });
      assert.equal(reopened.updateProject('alpha', { overview: null }).overview, null, 'null clears it');
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a GitHub repository that is not owner/name or a github.com address is refused, and nothing is written', () => {
  const { store, cleanup } = fixture();
  try {
    store.updateProject('alpha', { repo: 'my-org/my-app' });
    const before = store.getProject('alpha');
    for (const bad of ['not a repo', 'my-app', 'my-org/my-app/extra', 'https://gitlab.com/my-org/my-app', 'http://github.com/my-org/my-app',
      'github.com/my-org/my-app', ' my-org/my-app', 'my org/my-app', 'my-org/..', 'my-org/.', 'my-org/', '/my-app', 42]) {
      assert.throws(() => store.updateProject('alpha', { repo: bad }), { code: 'bad-repo' }, JSON.stringify(bad));
      assert.deepEqual(store.getProject('alpha'), before, JSON.stringify(bad));
      assert.throws(() => store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', repo: bad }), { code: 'bad-repo' }, JSON.stringify(bad));
    }
    assert.deepEqual(store.listProjects().map((p) => p.slug), ['alpha']);
  } finally { cleanup(); }
});

// ── Roles and permissions ────────────────────────────────────────────────────

test('the five roles exist in order, each with a description and its permissions; the permissions are named rows', () => {
  const { store, cleanup } = fixture();
  try {
    const roles = store.listRoles();
    assert.deepEqual(roles.map((r) => r.name), ['admin', 'editor', 'contributor', 'reviewer', 'viewer']);
    assert.ok(roles.every((r) => typeof r.description === 'string' && r.description.length > 10));
    assert.deepEqual(roles.map((r) => r.description), ROLES.map((r) => r.description));
    assert.deepEqual(store.listPermissions().map((p) => p.name),
      ['user.read', 'user.edit', 'ticket.read', 'ticket.create', 'ticket.edit', 'ticket.delete']);
    assert.deepEqual(store.listPermissions(), PERMISSIONS.map((p) => ({ name: p.name, description: p.description })));
    const of = Object.fromEntries(roles.map((r) => [r.name, r.permissions]));
    assert.deepEqual(of.admin, ['user.read', 'user.edit', 'ticket.read', 'ticket.create', 'ticket.edit', 'ticket.delete']);
    assert.deepEqual(of.editor, ['user.read', 'ticket.read', 'ticket.create', 'ticket.edit', 'ticket.delete']);
    assert.deepEqual(of.contributor, ['user.read', 'ticket.read', 'ticket.create', 'ticket.edit']);
    assert.deepEqual(of.reviewer, ['user.read', 'ticket.read']);
    assert.deepEqual(of.viewer, ['user.read', 'ticket.read']);
    // Only an admin may change roles.
    assert.deepEqual(roles.filter((r) => r.permissions.includes('user.edit')).map((r) => r.name), ['admin']);
  } finally { cleanup(); }
});

test('a person with no role reads as contributor, the project operator as admin, and a machine has no role', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    assert.equal(DEFAULT_ROLE, 'contributor');
    assert.equal(store.roleOf(human.id), 'admin', 'the operator of the first project is made admin');
    const second = store.createActor({ kind: 'human', name: 'Second' });
    assert.equal(store.roleOf(second.id), 'contributor');
    assert.equal(store.roleOf(machine.id), null);
    assert.equal(store.roleOf(9999), null);
    // A second project with another operator does not make a second admin: there is one already.
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: second.id });
    assert.equal(store.roleOf(second.id), 'contributor');
  } finally { cleanup(); }
});

test('a database from before roles gains the tables on open, and its project operators become admins; reopening changes nothing', () => {
  const { dir, path, store, human } = fixture();
  try {
    const other = store.createActor({ kind: 'human', name: 'Other' });
    store.close();
    // Take the database back to before roles existed.
    const raw = new DatabaseSync(path);
    raw.exec('DROP TABLE user_roles; DROP TABLE role_permissions; DROP TABLE roles; DROP TABLE permissions;');
    raw.close();
    let again = openStore(path);
    assert.equal(again.roleOf(human.id), 'admin');
    assert.equal(again.roleOf(other.id), 'contributor');
    assert.equal(again.listRoles().length, 5);
    // Once someone else is the admin, reopening never makes the operator one again.
    again.setRole({ actor: other.id, role: 'admin', by: human.id });
    again.setRole({ actor: human.id, role: 'viewer', by: other.id });
    again.close();
    again = openStore(path);
    assert.equal(again.roleOf(human.id), 'viewer');
    assert.equal(again.roleOf(other.id), 'admin');
    assert.equal(again.listRoles().length, 5, 'the roles are not written twice');
    again.close();
  } finally {
    try { store.close(); } catch { /* already closed by the test */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an admin changes a person\'s role, read back; nobody else can, a machine has none, and the last admin cannot go', () => {
  const { dir, path, store, human, machine } = fixture();
  try {
    const second = store.createActor({ kind: 'human', name: 'Second' });
    assert.deepEqual(store.setRole({ actor: second.id, role: 'reviewer', by: human.id }), { actor: second.id, role: 'reviewer' });
    assert.equal(store.roleOf(second.id), 'reviewer');
    const refused = (fn, code) => assert.throws(fn, (err) => err instanceof StoreError && err.code === code && err.message.length > 0, code);
    // A non-admin may not change anyone's role, their own included.
    refused(() => store.setRole({ actor: second.id, role: 'admin', by: second.id }), 'not-admin');
    refused(() => store.setRole({ actor: human.id, role: 'viewer', by: second.id }), 'not-admin');
    // A machine has no role to change, and cannot change one.
    refused(() => store.setRole({ actor: machine.id, role: 'viewer', by: human.id }), 'machine-account');
    refused(() => store.setRole({ actor: second.id, role: 'viewer', by: machine.id }), 'not-admin');
    refused(() => store.setRole({ actor: second.id, role: 'boss', by: human.id }), 'bad-role');
    refused(() => store.setRole({ actor: 9999, role: 'viewer', by: human.id }), 'unknown-actor');
    // The only admin cannot make themselves anything else, and nothing changes.
    refused(() => store.setRole({ actor: human.id, role: 'viewer', by: human.id }), 'last-admin');
    assert.equal(store.roleOf(human.id), 'admin');
    assert.equal(store.roleOf(second.id), 'reviewer');
    assert.equal(store.roleOf(machine.id), null);
    // With a second admin, the first may step down; then the second is the last.
    store.setRole({ actor: second.id, role: 'admin', by: human.id });
    store.setRole({ actor: human.id, role: 'editor', by: human.id });
    assert.equal(store.roleOf(human.id), 'editor');
    refused(() => store.setRole({ actor: second.id, role: 'contributor', by: second.id }), 'last-admin');
    // Setting the role someone already has is fine, and the last admin stays admin.
    assert.deepEqual(store.setRole({ actor: second.id, role: 'admin', by: second.id }), { actor: second.id, role: 'admin' });
    // The role is kept: a reopened store reads the same.
    store.close();
    const again = openStore(path);
    assert.equal(again.roleOf(human.id), 'editor');
    assert.equal(again.roleOf(second.id), 'admin');
    again.close();
  } finally {
    try { store.close(); } catch { /* already closed by the test */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a database from before project membership makes every person a member of every project on open; machines never; reopening adds nobody back', () => {
  const { dir, path, store, human, machine } = fixture();
  try {
    const other = store.createActor({ kind: 'human', name: 'Other' });
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    store.close();
    // Take the database back to before membership existed.
    const raw = new DatabaseSync(path);
    raw.exec('DROP INDEX project_members_by_actor; DROP TABLE project_members;');
    raw.close();
    let again = openStore(path);
    for (const slug of ['alpha', 'beta']) {
      assert.deepEqual(again.listMembers(slug).map((m) => m.name), ['Operator', 'Other'], slug);
      assert.ok(again.listMembers(slug).every((m) => m.addedBy === null && m.addedAt), 'filled by the tracker itself');
    }
    assert.deepEqual(again.projectsOf(other.id).map((p) => p.slug), ['alpha', 'beta']);
    assert.deepEqual(again.projectsOf(machine.id), []);
    // Once the table exists, a removed member stays removed across a reopen.
    again.removeMember({ project: 'beta', actor: other.id, by: human.id });
    again.close();
    again = openStore(path);
    assert.deepEqual(again.listMembers('beta').map((m) => m.name), ['Operator']);
    assert.deepEqual(again.projectsOf(other.id).map((p) => p.slug), ['alpha']);
    again.close();
  } finally {
    try { store.close(); } catch { /* already closed by the test */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a new project makes its creator, owner and operator members, never a machine; a new owner joins too', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const maker = store.createActor({ kind: 'human', name: 'Maker' });
    const owner = store.createActor({ kind: 'human', name: 'Owner' });
    const bystander = store.createActor({ kind: 'human', name: 'Bystander' });
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id, owner: owner.id, createdBy: maker.id });
    const members = store.listMembers('beta');
    assert.deepEqual(members.map((m) => m.name), ['Maker', 'Operator', 'Owner']);
    assert.ok(members.every((m) => m.addedBy?.id === maker.id), 'added by the creator');
    assert.deepEqual(store.projectsOf(bystander.id), []);
    // A machine operator is never a member.
    store.createProject({ slug: 'gamma', name: 'Gamma', prefix: 'GA', operator: machine.id });
    assert.deepEqual(store.listMembers('gamma'), []);
    // Naming a new owner makes them a member.
    store.updateProject('gamma', { owner: bystander.id });
    assert.deepEqual(store.listMembers('gamma').map((m) => m.name), ['Bystander']);
    assert.equal(store.listMembers('nope'), null);
    // A project with members is still deleted cleanly when it holds no tickets.
    assert.deepEqual(store.deleteProject('beta'), { slug: 'beta', prefix: 'BE' });
    assert.deepEqual(store.projectsOf(maker.id), []);
  } finally { cleanup(); }
});

test('an admin adds and removes members, read back; the owner and operator stay; a non-admin and a machine are refused', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const owner = store.createActor({ kind: 'human', name: 'Owner' });
    const second = store.createActor({ kind: 'human', name: 'Second' });
    store.updateProject('alpha', { owner: owner.id });
    const names = () => store.listMembers('alpha').map((m) => m.name);
    const refused = (fn, code) => assert.throws(fn, (err) => err instanceof StoreError && err.code === code && err.message.length > 0, code);
    assert.deepEqual(names(), ['Operator', 'Owner']);
    assert.deepEqual(store.addMember({ project: 'alpha', actor: second.id, by: human.id }), { project: 'alpha', actor: second.id });
    assert.deepEqual(names(), ['Operator', 'Owner', 'Second']);
    assert.equal(store.listMembers('alpha').find((m) => m.id === second.id).addedBy.name, 'Operator');
    refused(() => store.addMember({ project: 'alpha', actor: second.id, by: human.id }), 'already-member');
    // Only an admin changes members.
    refused(() => store.removeMember({ project: 'alpha', actor: second.id, by: second.id }), 'not-admin');
    refused(() => store.addMember({ project: 'alpha', actor: second.id, by: machine.id }), 'not-admin');
    // A machine is never a member.
    refused(() => store.addMember({ project: 'alpha', actor: machine.id, by: human.id }), 'machine-account');
    refused(() => store.addMember({ project: 'nope', actor: second.id, by: human.id }), 'unknown-project');
    refused(() => store.addMember({ project: 'alpha', actor: 9999, by: human.id }), 'unknown-actor');
    // The owner and operator cannot be removed, with a plain reason.
    assert.throws(() => store.removeMember({ project: 'alpha', actor: owner.id, by: human.id }),
      (err) => err.code === 'required-member' && /Alpha's owner/.test(err.message));
    assert.throws(() => store.removeMember({ project: 'alpha', actor: human.id, by: human.id }),
      (err) => err.code === 'required-member' && /Alpha's operator/.test(err.message));
    assert.deepEqual(names(), ['Operator', 'Owner', 'Second']);
    assert.deepEqual(store.removeMember({ project: 'alpha', actor: second.id, by: human.id }), { project: 'alpha', actor: second.id });
    assert.deepEqual(names(), ['Operator', 'Owner']);
    refused(() => store.removeMember({ project: 'alpha', actor: second.id, by: human.id }), 'not-member');
  } finally { cleanup(); }
});

test('projectsVisibleTo: a machine and an admin see every project; any other person only the ones they are a member of, following each change', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    const person = store.createActor({ kind: 'human', name: 'Person' });
    assert.deepEqual(store.projectsVisibleTo(machine.id), ['alpha', 'beta']);
    assert.deepEqual(store.projectsVisibleTo(human.id), ['alpha', 'beta']);
    assert.equal(store.seesEveryProject(machine.id), true);
    assert.equal(store.seesEveryProject(human.id), true);
    assert.deepEqual(store.projectsVisibleTo(person.id), [], 'a person on no project sees none');
    assert.equal(store.seesEveryProject(person.id), false);
    store.addMember({ project: 'beta', actor: person.id, by: human.id });
    assert.deepEqual(store.projectsVisibleTo(person.id), ['beta']);
    // Made an admin, they see everything; back to a viewer, only their own again.
    store.setRole({ actor: person.id, role: 'admin', by: human.id });
    assert.deepEqual(store.projectsVisibleTo(person.id), ['alpha', 'beta']);
    store.setRole({ actor: person.id, role: 'viewer', by: human.id });
    assert.deepEqual(store.projectsVisibleTo(person.id), ['beta']);
    store.removeMember({ project: 'beta', actor: person.id, by: human.id });
    assert.deepEqual(store.projectsVisibleTo(person.id), []);
    assert.deepEqual(store.projectsVisibleTo(9999), []);
    assert.equal(store.seesEveryProject(9999), false);
  } finally { cleanup(); }
});

test('roles are recorded, not enforced: a viewer still files, changes and comments on tickets as before', () => {
  const { store, human, cleanup } = fixture();
  try {
    const viewer = store.createActor({ kind: 'human', name: 'Viewer' });
    store.setRole({ actor: viewer.id, role: 'viewer', by: human.id });
    const t = store.fileTicket({ project: 'alpha', actor: viewer.id, name: 'Still works', status: 'Requested' });
    store.changeTicket(t.id, { actor: viewer.id, name: 'Still works, renamed' });
    assert.equal(store.getTicket(t.id).name, 'Still works, renamed');
    store.postComment({ ticket: t.id, author: viewer.id, body: 'and comments' });
    assert.equal(store.deleteTicket(t.id, { actor: viewer.id }) != null, true);
  } finally { cleanup(); }
});

test('the people are the human actors only, by id and name, never a token', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.issueToken(human.id);
    const second = store.createActor({ kind: 'human', name: 'Second' });
    assert.deepEqual(store.listPeople(), [{ id: human.id, name: 'Operator' }, { id: second.id, name: 'Second' }]);
    assert.ok(!store.listPeople().some((p) => p.id === machine.id));
  } finally { cleanup(); }
});

test('a database made before projects had a web address, logo and owner gains the columns, and every project and ticket is unchanged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'old.db');
  try {
    // The shape the live tracker was made with, before this change.
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE actors (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('human', 'machine')), name TEXT NOT NULL, token_hash TEXT);
      CREATE TABLE projects (slug TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL UNIQUE, operator INTEGER REFERENCES actors(id), next_number INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE tickets (id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(slug), number INTEGER NOT NULL, name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, priority TEXT, tags TEXT NOT NULL DEFAULT '[]', assignee INTEGER REFERENCES actors(id),
        loop_note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, UNIQUE (project, number));
      INSERT INTO actors (kind, name) VALUES ('human', 'Old operator');
      INSERT INTO projects (slug, name, prefix, operator, next_number) VALUES ('old', 'Old', 'OL', 1, 3);
      INSERT INTO tickets (id, project, number, name, description, status, priority, tags, assignee, loop_note, created_at, updated_at, version)
        VALUES ('OL-1', 'old', 1, 'First', 'the spec', 'queued', 'high', '["x"]', 1, 'note', '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z', 4),
               ('OL-2', 'old', 2, 'Second', '', 'live', NULL, '[]', NULL, '', '2026-10-03T00:00:00.000Z', '2026-10-03T00:00:00.000Z', 1);
    `);
    const ticketsBefore = old.prepare('SELECT * FROM tickets ORDER BY id').all();
    old.close();

    const store = openStore(path);
    try {
      assert.deepEqual(store.getProject('old'), { slug: 'old', name: 'Old', prefix: 'OL', operator: 1, url: null, logo: null, owner: null, repo: null, alertEmail: null, alertPhone: null, overview: null, handOverEmail: false, supabaseUrl: null });
      assert.deepEqual(store.listTickets('old').map((t) => [t.id, t.name, t.status, t.version]), [['OL-1', 'First', 'queued', 4], ['OL-2', 'Second', 'live', 1]]);
      // The next ticket still takes the old project's next number.
      assert.equal(store.fileTicket({ project: 'old', actor: 1, name: 'Third', status: 'queued' }).id, 'OL-3');
      assert.equal(store.createProject({ slug: 'new-one', name: 'New', prefix: 'NW', owner: 1, url: 'https://n.example' }).owner, 1);
      // SP-488: the switch turns on and off, reads back, and refuses anything but true or false.
      assert.equal(store.updateProject('old', { handOverEmail: true }).handOverEmail, true);
      assert.equal(store.getProject('old').handOverEmail, true);
      assert.throws(() => store.updateProject('old', { handOverEmail: 'on' }), { code: 'bad-handover-email' });
      assert.equal(store.updateProject('old', { handOverEmail: false }).handOverEmail, false);
    } finally { store.close(); }

    // Opened a second time, nothing is added twice, and the old rows are byte-for-byte what they were.
    const again = openStore(path);
    again.close();
    const raw = new DatabaseSync(path);
    try {
      assert.deepEqual(raw.prepare('PRAGMA table_info(projects)').all().map((c) => c.name),
        ['slug', 'name', 'prefix', 'operator', 'next_number', 'url', 'logo', 'owner', 'repo', 'alert_email', 'alert_phone', 'overview', 'handover_email', 'supabase_url']);
      // SP-488: every project already there reads its Hand-Over Email switch as off.
      assert.deepEqual(raw.prepare('SELECT slug, handover_email FROM projects ORDER BY slug').all().map((r) => [r.slug, r.handover_email]), [['new-one', 0], ['old', 0]]);
      // Every old column byte-for-byte; the one new column, place (SP-249), empty.
      assert.deepEqual(raw.prepare("SELECT * FROM tickets WHERE id IN ('OL-1', 'OL-2') ORDER BY id").all().map((r) => ({ ...r })),
        ticketsBefore.map((r) => ({ ...r, place: null, type: null, started_by: null, outcome: null, suggest_run: null, suggest_at: null, suggest_places: null })));
    } finally { raw.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a database made before tickets had a place gains the column, every ticket\'s place empty, nothing else touched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'old.db');
  try {
    const first = openStore(path);
    const human = first.createActor({ kind: 'human', name: 'Operator' });
    first.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
    first.fileTicket({ project: 'alpha', actor: human.id, name: 'One', status: 'queued', priority: 'high' });
    first.fileTicket({ project: 'alpha', actor: human.id, name: 'Two', status: 'live' });
    first.close();
    // Make it the shape it had before: no place column.
    const old = new DatabaseSync(path);
    old.exec('ALTER TABLE tickets DROP COLUMN place');
    const before = old.prepare('SELECT * FROM tickets ORDER BY id').all().map((r) => ({ ...r }));
    old.close();
    assert.equal('place' in before[0], false);

    const store = openStore(path);
    try {
      assert.deepEqual(store.listTickets('alpha').map((t) => [t.id, t.place]), [['AL-1', null], ['AL-2', null]]);
    } finally { store.close(); }
    const raw = new DatabaseSync(path);
    try {
      assert.deepEqual(raw.prepare('SELECT * FROM tickets ORDER BY id').all().map((r) => ({ ...r })),
        before.map((r) => ({ ...r, place: null })));
    } finally { raw.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('orderTickets: places 1..n in one write, each move an event and a version bump, read back', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    for (const name of ['A', 'B', 'C', 'D']) store.fileTicket({ project: 'alpha', actor: machine.id, name, status: 'queued' });
    assert.equal(store.getTicket('AL-1').place, null);
    const r = store.orderTickets('alpha', { ids: ['AL-3', 'al-1', 'AL-2'], actor: human.id });
    assert.deepEqual(r.tickets.map((t) => [t.id, t.place]), [['AL-3', 1], ['AL-1', 2], ['AL-2', 3]]);
    assert.deepEqual(r.changed, ['AL-3', 'AL-1', 'AL-2']);
    assert.equal(store.getTicket('AL-4').place, null, 'a ticket not named keeps its place');
    assert.equal(store.getTicket('AL-3').version, 2);
    const ev = store.listEvents('AL-3').find((e) => e.field === 'place');
    assert.equal(ev.from, null);
    assert.equal(ev.to, '1');
    assert.equal(ev.actor, human.id);

    // The same order again moves nothing: no event, no version bump.
    const again = store.orderTickets('alpha', { ids: ['AL-3', 'AL-1', 'AL-2'], actor: human.id });
    assert.deepEqual(again.changed, []);
    assert.equal(store.getTicket('AL-3').version, 2);
    // A new order moves only the ones whose place changed.
    const swap = store.orderTickets('alpha', { ids: ['AL-1', 'AL-3'], actor: human.id });
    assert.deepEqual(swap.changed, ['AL-1', 'AL-3']);
    assert.equal(store.listEvents('AL-1').filter((e) => e.field === 'place').at(-1).from, '2');
  } finally { cleanup(); }
});

test('orderTickets: a partial order on top of an existing one renumbers the others after it, no two sharing a place', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    for (const name of ['A', 'B', 'C', 'D', 'E']) store.fileTicket({ project: 'alpha', actor: machine.id, name, status: 'queued' });
    store.orderTickets('alpha', { ids: ['AL-1', 'AL-2', 'AL-3'], actor: human.id });
    // The review's example: AL-4 alone, sent after AL-1..3 hold places 1..3.
    const r = store.orderTickets('alpha', { ids: ['AL-4'], actor: human.id });
    const placed = store.listTickets('alpha').map((t) => [t.id, t.place]);
    assert.deepEqual(placed, [['AL-1', 2], ['AL-2', 3], ['AL-3', 4], ['AL-4', 1], ['AL-5', null]],
      'the others keep their order, one place down; an unplaced ticket stays unplaced');
    assert.deepEqual(r.tickets.map((t) => [t.id, t.place]), [['AL-4', 1]]);
    assert.deepEqual(r.changed, ['AL-4', 'AL-1', 'AL-2', 'AL-3']);
    const ev = store.listEvents('AL-1').filter((e) => e.field === 'place').at(-1);
    assert.equal(ev.from, '1');
    assert.equal(ev.to, '2');
    assert.equal(store.getTicket('AL-1').version, 3, 'one version bump per move');

    // Moving one from the middle to the front closes its gap.
    store.orderTickets('alpha', { ids: ['AL-3'], actor: human.id });
    const places = store.listTickets('alpha').map((t) => t.place).filter((p) => p !== null);
    assert.deepEqual([...places].sort((a, b) => a - b), [1, 2, 3, 4], 'places stay 1..n, none shared');
    assert.deepEqual(store.listTickets('alpha').map((t) => [t.id, t.place]),
      [['AL-1', 3], ['AL-2', 4], ['AL-3', 1], ['AL-4', 2], ['AL-5', null]]);
  } finally { cleanup(); }
});

test('orderTickets: a started ticket that still has a place is not touched when the waiting ones are reordered', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    for (const name of ['A', 'B', 'C']) store.fileTicket({ project: 'alpha', actor: machine.id, name, status: 'queued' });
    store.orderTickets('alpha', { ids: ['AL-1', 'AL-2', 'AL-3'], actor: human.id });
    // AL-1 is claimed: it keeps place 1 after it leaves Queued.
    store.changeTicket('AL-1', { actor: machine.id, ifStatus: 'queued', status: 'building' });
    const before = store.getTicket('AL-1');
    const eventsBefore = store.listEvents('AL-1').length;
    const r = store.orderTickets('alpha', { ids: ['AL-3'], actor: human.id });
    const after = store.getTicket('AL-1');
    assert.equal(after.version, before.version, 'no version bump on the Building ticket');
    assert.equal(after.updatedAt, before.updatedAt, 'its time in the stage is not reset');
    assert.equal(after.place, before.place, 'its old place is left as it was');
    assert.equal(store.listEvents('AL-1').length, eventsBefore, 'no place event on it');
    assert.ok(!r.changed.includes('AL-1'));
    // The waiting ones still adjust: AL-3 first, AL-2 after it.
    assert.equal(store.getTicket('AL-3').place, 1);
    assert.equal(store.getTicket('AL-2').place, 2);
  } finally { cleanup(); }
});

test('orderTickets: an id from another project, an unknown or a repeated id changes nothing', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'A', status: 'queued' });
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'B', status: 'queued' });
    store.fileTicket({ project: 'beta', actor: machine.id, name: 'X', status: 'queued' });
    for (const ids of [['AL-1', 'BE-1'], ['AL-2', 'AL-9'], ['AL-1', 'AL-1'], [], ['AL-1', '']]) {
      assert.throws(() => store.orderTickets('alpha', { ids, actor: human.id }),
        (err) => err instanceof StoreError && err.code === 'bad-order', JSON.stringify(ids));
    }
    for (const id of ['AL-1', 'AL-2', 'BE-1']) {
      const t = store.getTicket(id);
      assert.equal(t.place, null, id);
      assert.equal(t.version, 1, id);
    }
    assert.throws(() => store.orderTickets('nope', { ids: ['AL-1'], actor: human.id }), (err) => err.code === 'unknown-project');
  } finally { cleanup(); }
});

test('stage colours: set, read back, cleared, kept across a reopen; a bad colour or status writes nothing', () => {
  const { path, store, cleanup } = fixture();
  try {
    assert.deepEqual(store.stageColours(), {});
    assert.deepEqual(store.setStageColours({ Queued: '#2B9CF2', 'In review': '#cc0000' }), { 'in review': '#cc0000', queued: '#2b9cf2' });
    assert.deepEqual(store.setStageColours({ queued: null, Live: '#00aa00' }), { 'in review': '#cc0000', live: '#00aa00' });
    const again = openStore(path);
    try { assert.deepEqual(again.stageColours(), { 'in review': '#cc0000', live: '#00aa00' }); } finally { again.close(); }
    const before = store.stageColours();
    for (const colours of [{ Queued: 'blue' }, { Queued: '#abc' }, { Queued: '#2b9cf2', Live: '#zzzzzz' }, { Nope: '#2b9cf2' }, null, ['#2b9cf2']]) {
      assert.throws(() => store.setStageColours(colours), StoreError, JSON.stringify(colours));
    }
    assert.deepEqual(store.stageColours(), before, 'a refused set writes nothing, not even its good values');
  } finally { cleanup(); }
});

test('monthly costs: with nothing saved nothing is copied; a saved month fills the months that have begun, as real amounts that later edits leave alone', () => {
  const { store, cleanup } = fixture();
  try {
    // The fixture's clock is in October 2026.
    assert.deepEqual(store.monthlyCosts(), { first: '2026-09', current: '2026-10', next: '2026-11', months: [] });
    const saved = store.setMonthlyCost('2026-09', 200);
    assert.deepEqual(saved.months, [{ month: '2026-09', amount: 200, copied: false }, { month: '2026-10', amount: 200, copied: true }]);
    // Changing September afterwards leaves the October that was copied from it.
    assert.deepEqual(store.setMonthlyCost('2026-09', 300).months, [{ month: '2026-09', amount: 300, copied: false }, { month: '2026-10', amount: 200, copied: true }]);
    // Typing over a copied month makes it a typed one; next month may be set before it begins.
    store.setMonthlyCost('2026-10', 450.5);
    const next = store.setMonthlyCost('2026-11', 0);
    assert.deepEqual(next.months.map((m) => [m.month, m.amount, m.copied]), [['2026-09', 300, false], ['2026-10', 450.5, false], ['2026-11', 0, false]]);
  } finally { cleanup(); }
});

test('monthly costs: the first read in a new month saves it as the month before, every missed month in order', () => {
  const { path, cleanup } = accountsFixture();
  try {
    const clock = { at: Date.UTC(2026, 8, 15, 12, 0, 0) };
    const store = openStore(path, { now: () => new Date(clock.at).toISOString() });
    try {
      store.setMonthlyCost('2026-09', 200);
      clock.at = Date.UTC(2026, 11, 3, 12, 0, 0);
      const read = store.monthlyCosts();
      assert.deepEqual(read.months.map((m) => [m.month, m.amount, m.copied]), [['2026-09', 200, false], ['2026-10', 200, true], ['2026-11', 200, true], ['2026-12', 200, true]]);
      // Mountain time: the evening of the 30th there is already the 1st in UTC.
      clock.at = Date.UTC(2027, 0, 1, 3, 0, 0);
      assert.equal(store.monthlyCosts().current, '2026-12');
      clock.at = Date.UTC(2027, 0, 1, 8, 0, 0);
      assert.equal(store.monthlyCosts().months.at(-1).month, '2027-01');
    } finally { store.close(); }
  } finally { cleanup(); }
});

test('monthly costs: months between two saved months are copied from the month before, whatever order they were saved in', () => {
  for (const order of [['2026-12', '2026-09'], ['2027-01', '2026-09']]) {
    const { path, cleanup } = accountsFixture();
    try {
      const store = openStore(path, { now: () => new Date(Date.UTC(2026, 11, 3, 12, 0, 0)).toISOString() });
      try {
        store.setMonthlyCost(order[0], 500);
        const read = store.setMonthlyCost(order[1], 200);
        const by = Object.fromEntries(read.months.map((m) => [m.month, m]));
        assert.deepEqual([by['2026-10'].amount, by['2026-10'].copied, by['2026-11'].amount, by['2026-11'].copied], [200, true, 200, true], order.join(' then '));
        assert.equal(by['2026-09'].amount, 200);
        assert.equal(by[order[0]].amount, 500);
        assert.equal(by[order[0]].copied, false);
        if (order[0] === '2026-12') assert.equal(by['2026-12'].amount, 500);
      } finally { store.close(); }
    } finally { cleanup(); }
  }
});

test('monthly costs: a bad month or amount is refused and writes nothing', () => {
  const { store, cleanup } = fixture();
  try {
    store.setMonthlyCost('2026-09', 100);
    const before = store.monthlyCosts();
    for (const month of ['2026-08', '2026-12', '2026-9', '2026-13', 'soon', null, 202610]) {
      assert.throws(() => store.setMonthlyCost(month, 100), (e) => e instanceof StoreError && e.code === 'bad-month', String(month));
    }
    for (const amount of [-1, 1_000_000.01, 1_000_001, 10.005, NaN, Infinity, '50', '', null, undefined]) {
      assert.throws(() => store.setMonthlyCost('2026-10', amount), (e) => e instanceof StoreError && e.code === 'bad-amount', String(amount));
    }
    store.setMonthlyCost('2026-10', 1_000_000);
    store.setMonthlyCost('2026-10', 0.01);
    assert.deepEqual(store.monthlyCosts().months.map((m) => m.amount), [100, 0.01]);
    assert.notDeepEqual(before.months, store.monthlyCosts().months);
  } finally { cleanup(); }
});

/** A store whose clock only moves when the test moves it, with one person and one machine. */
function accountsFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'tracker.db');
  const clock = { at: Date.UTC(2026, 10, 1, 12, 0, 0) };
  const store = openStore(path, { now: () => new Date(clock.at).toISOString() });
  const person = store.createActor({ kind: 'human', name: 'Person' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  const advance = (ms) => { clock.at += ms; };
  const cleanup = () => { store.close(); rmSync(dir, { recursive: true, force: true }); };
  return { dir, path, store, person, machine, advance, cleanup };
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** The database file and its write-ahead log, as text, to search for things that must not be there. */
function rawBytes(path) {
  let wal = '';
  try { wal = readFileSync(`${path}-wal`).toString('latin1'); } catch { /* no log */ }
  return readFileSync(path).toString('latin1') + wal;
}

test('a person\'s password: the right one finds them, a wrong one, an unknown email or no password finds nobody', () => {
  const { store, person, cleanup } = accountsFixture();
  try {
    assert.equal(store.setEmail(person.id, '  Person@Example.COM '), 'person@example.com');
    assert.equal(store.emailOf(person.id), 'person@example.com');
    assert.equal(store.checkPassword({ email: 'person@example.com', password: 'correct horse battery' }), null);
    store.setPassword(person.id, 'correct horse battery');
    assert.deepEqual(store.checkPassword({ email: 'PERSON@example.com', password: 'correct horse battery' }), person);
    assert.equal(store.checkPassword({ email: 'person@example.com', password: 'correct horse batterY' }), null);
    assert.equal(store.checkPassword({ email: 'nobody@example.com', password: 'correct horse battery' }), null);
    assert.equal(store.checkPassword({ email: 'person@example.com', password: undefined }), null);
    // A new password replaces the old one.
    store.setPassword(person.id, 'a different long one');
    assert.equal(store.checkPassword({ email: 'person@example.com', password: 'correct horse battery' }), null);
    assert.equal(store.checkPassword({ email: 'person@example.com', password: 'a different long one' })?.id, person.id);
    // getActor and listPeople still never show an email or a password.
    assert.deepEqual(store.getActor(person.id), person);
    assert.deepEqual(store.listPeople(), [{ id: person.id, name: 'Person' }]);
  } finally { cleanup(); }
});

test('the asynchronous password check gives the same answers and lets other work run while it checks (SP-452)', async () => {
  const { store, person, cleanup } = accountsFixture();
  try {
    store.setEmail(person.id, 'person@example.com');
    assert.equal(await store.checkPasswordAsync({ email: 'person@example.com', password: 'correct horse battery' }), null, 'no password yet');
    store.setPassword(person.id, 'correct horse battery');
    assert.deepEqual(await store.checkPasswordAsync({ email: 'PERSON@example.com', password: 'correct horse battery' }), person);
    assert.equal(await store.checkPasswordAsync({ email: 'person@example.com', password: 'correct horse batterY' }), null);
    assert.equal(await store.checkPasswordAsync({ email: 'person@example.com', password: undefined }), null);

    // An unknown email is still checked in full, against a hash nobody matches,
    // and while any check runs the event loop keeps turning.
    let turns = 0;
    const timer = setInterval(() => { turns += 1; }, 1);
    let unknown;
    try {
      unknown = await store.checkPasswordAsync({ email: 'nobody@example.com', password: 'correct horse battery' });
    } finally { clearInterval(timer); }
    assert.equal(unknown, null);
    assert.ok(turns > 0, 'timers ran while the password was checked, so the check did not block');
  } finally { cleanup(); }
});

test('a password reset while the old one is being checked does not let the old one sign in (SP-452)', async () => {
  const { store, person, cleanup } = accountsFixture();
  try {
    store.setEmail(person.id, 'person@example.com');
    store.setPassword(person.id, 'correct horse battery');
    const checking = store.checkPasswordAsync({ email: 'person@example.com', password: 'correct horse battery' });
    store.setPassword(person.id, 'a brand new passphrase');
    assert.equal(await checking, null, 'the old password, checked as the reset landed, is refused');
    assert.deepEqual(await store.checkPasswordAsync({ email: 'person@example.com', password: 'a brand new passphrase' }), person);
  } finally { cleanup(); }
});

test('a password under 12 characters is refused and the old one stays', () => {
  const { store, person, cleanup } = accountsFixture();
  try {
    store.setEmail(person.id, 'p@example.com');
    store.setPassword(person.id, 'twelve chars');
    for (const bad of ['elevenchars', '', undefined, 12345678901234]) {
      assert.throws(() => store.setPassword(person.id, bad), { code: 'weak-password' });
    }
    assert.equal(store.checkPassword({ email: 'p@example.com', password: 'twelve chars' })?.id, person.id);
  } finally { cleanup(); }
});

test('an email is unique whatever its case, and a bad one is refused', () => {
  const { store, person, cleanup } = accountsFixture();
  try {
    const other = store.createActor({ kind: 'human', name: 'Other' });
    store.setEmail(person.id, 'same@example.com');
    assert.throws(() => store.setEmail(other.id, 'SAME@Example.com'), { code: 'duplicate-email' });
    assert.equal(store.emailOf(other.id), null);
    assert.equal(store.setEmail(person.id, 'Same@example.com'), 'same@example.com');
    assert.deepEqual(store.actorForEmail('SAME@EXAMPLE.COM'), person);
    assert.equal(store.actorForEmail('else@example.com'), null);
    for (const bad of ['', 'not-an-email', 'a@b', 'two words@example.com', null]) {
      assert.throws(() => store.setEmail(other.id, bad), { code: 'bad-email' });
    }
  } finally { cleanup(); }
});

test('a machine is refused an email, a password, a session and a setup link, and nothing is written', () => {
  const { store, person, machine, cleanup } = accountsFixture();
  try {
    assert.throws(() => store.setEmail(machine.id, 'loop@example.com'), { code: 'machine-account' });
    assert.throws(() => store.setPassword(machine.id, 'a long enough password'), { code: 'machine-account' });
    assert.throws(() => store.startSession(machine.id), { code: 'machine-account' });
    assert.throws(() => store.makeLink({ purpose: 'setup', email: 'loop@example.com', actor: machine.id, madeBy: person.id }), { code: 'machine-account' });
    assert.throws(() => store.startSession(999), { code: 'unknown-actor' });
    assert.equal(store.actorForEmail('loop@example.com'), null);
    // Its sign-in token still works exactly as before.
    assert.equal(store.actorForToken(store.issueToken(machine.id))?.id, machine.id);
  } finally { cleanup(); }
});

test('a session finds its person, lasts 30 days, and ends one at a time or all at once', () => {
  const { store, person, advance, cleanup } = accountsFixture();
  try {
    const a = store.startSession(person.id);
    const b = store.startSession(person.id);
    assert.match(a.token, /^[A-Za-z0-9_-]{40,}$/);
    assert.equal(a.expiresAt, '2026-12-01T12:00:00.000Z');
    assert.deepEqual(store.actorForSession(a.token), person);
    assert.equal(store.actorForSession('not-a-session'), null);
    assert.equal(store.actorForSession(undefined), null);
    // A session token is not a sign-in token, nor the other way round.
    assert.equal(store.actorForToken(a.token), null);

    assert.equal(store.endSession(a.token), true);
    assert.equal(store.endSession(a.token), false);
    assert.equal(store.actorForSession(a.token), null);
    assert.equal(store.actorForSession(b.token)?.id, person.id);

    const c = store.startSession(person.id);
    assert.equal(store.endAllSessions(person.id), 2);
    assert.equal(store.actorForSession(b.token), null);
    assert.equal(store.actorForSession(c.token), null);

    const d = store.startSession(person.id);
    advance(30 * DAY - 1);
    assert.equal(store.actorForSession(d.token)?.id, person.id);
    advance(1);
    assert.equal(store.actorForSession(d.token), null);
  } finally { cleanup(); }
});

test('a setup link gives an existing person an email and a password, once', () => {
  const { store, person, machine, cleanup } = accountsFixture();
  try {
    const link = store.makeLink({ purpose: 'setup', email: 'Dane@Example.com', actor: person.id, madeBy: machine.id });
    assert.equal(link.expiresAt, '2026-11-08T12:00:00.000Z');
    assert.equal(store.emailOf(person.id), null);
    const used = store.useLink({ token: link.token, password: 'my first password' });
    assert.deepEqual(used, { purpose: 'setup', actor: person });
    assert.equal(store.emailOf(person.id), 'dane@example.com');
    assert.equal(store.checkPassword({ email: 'dane@example.com', password: 'my first password' })?.id, person.id);
    assert.throws(() => store.useLink({ token: link.token, password: 'a second password' }), { code: 'used-link' });
    assert.equal(store.checkPassword({ email: 'dane@example.com', password: 'a second password' }), null);
  } finally { cleanup(); }
});

test('an invite link makes a new person with its email, the name given and the password, once', () => {
  const { store, person, cleanup } = accountsFixture();
  try {
    const link = store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: person.id });
    assert.equal(link.expiresAt, '2026-11-08T12:00:00.000Z');
    assert.throws(() => store.useLink({ token: link.token, password: 'a long password' }), { code: 'missing' });
    const { purpose, actor } = store.useLink({ token: link.token, password: 'a long password', name: ' New Person ' });
    assert.equal(purpose, 'invite');
    assert.deepEqual(actor, { id: actor.id, kind: 'human', name: 'New Person' });
    assert.equal(store.checkPassword({ email: 'new@example.com', password: 'a long password' })?.id, actor.id);
    assert.throws(() => store.useLink({ token: link.token, password: 'a long password', name: 'Twice' }), { code: 'used-link' });
    assert.equal(store.actorsNamed({ kind: 'human', name: 'Twice' }).length, 0);
    // Nobody can be invited at an email a person already holds.
    assert.throws(() => store.makeLink({ purpose: 'invite', email: 'NEW@example.com', madeBy: person.id }), { code: 'duplicate-email' });
  } finally { cleanup(); }
});

test('open invites: one per email, listed with who invited and when it expires, cancelled for good; never a token or hash', () => {
  const { store, person, advance, cleanup } = accountsFixture();
  try {
    assert.deepEqual(store.listInvites(), []);
    const first = store.makeLink({ purpose: 'invite', email: 'New@Example.com', madeBy: person.id });
    assert.throws(() => store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: person.id }), { code: 'duplicate-invite' });
    advance(HOUR);
    const second = store.makeLink({ purpose: 'invite', email: 'other@example.com', madeBy: person.id });
    const listed = store.listInvites();
    assert.deepEqual(listed.map(({ id, ...rest }) => rest), [
      { email: 'new@example.com', invitedBy: { id: person.id, name: 'Person' }, createdAt: '2026-11-01T12:00:00.000Z', expiresAt: '2026-11-08T12:00:00.000Z' },
      { email: 'other@example.com', invitedBy: { id: person.id, name: 'Person' }, createdAt: '2026-11-01T13:00:00.000Z', expiresAt: '2026-11-08T13:00:00.000Z' },
    ]);
    const text = JSON.stringify(listed);
    for (const secret of [first.token, second.token]) assert.ok(!text.includes(secret));
    assert.ok(!/[0-9a-f]{64}/.test(text), 'no hash');

    assert.deepEqual(store.cancelInvite(listed[0].id), { cancelled: listed[0].id });
    assert.throws(() => store.useLink({ token: first.token, password: 'a long password', name: 'Late' }), { code: 'unknown-link' });
    assert.throws(() => store.cancelInvite(listed[0].id), { code: 'unknown-invite' });
    assert.throws(() => store.cancelInvite('1'), { code: 'unknown-invite' });
    assert.deepEqual(store.listInvites().map((i) => i.email), ['other@example.com']);
    // Cancelled, the email may be invited again.
    store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: person.id });

    // A used invite is not open and cannot be cancelled; it stays as the record.
    store.useLink({ token: second.token, password: 'a long password', name: 'Other' });
    assert.deepEqual(store.listInvites().map((i) => i.email), ['new@example.com']);
    assert.throws(() => store.cancelInvite(listed[1].id), { code: 'unknown-invite' });

    // An expired invite is not open: it is not listed, and the email may be invited again.
    advance(7 * DAY);
    assert.deepEqual(store.listInvites(), []);
    store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: person.id });
    assert.equal(store.listInvites().length, 1);
    // Setup and reset links are never invites.
    store.setEmail(person.id, 'p@example.com');
    const reset = store.makeLink({ purpose: 'reset', email: 'p@example.com' });
    assert.equal(store.listInvites().length, 1);
    assert.ok(store.cancelLink(reset.token));
  } finally { cleanup(); }
});

test('a reset link sets a new password, once, and ends every session that person had', () => {
  const { store, person, cleanup } = accountsFixture();
  try {
    const other = store.createActor({ kind: 'human', name: 'Other' });
    store.setEmail(person.id, 'p@example.com');
    store.setPassword(person.id, 'the old password');
    const mine = store.startSession(person.id);
    const theirs = store.startSession(other.id);
    assert.throws(() => store.makeLink({ purpose: 'reset', email: 'nobody@example.com' }), { code: 'unknown-email' });
    const link = store.makeLink({ purpose: 'reset', email: 'P@example.com' });
    assert.equal(link.expiresAt, '2026-11-01T13:00:00.000Z');
    assert.deepEqual(store.useLink({ token: link.token, password: 'the new password' }), { purpose: 'reset', actor: person });
    assert.equal(store.checkPassword({ email: 'p@example.com', password: 'the old password' }), null);
    assert.equal(store.checkPassword({ email: 'p@example.com', password: 'the new password' })?.id, person.id);
    assert.equal(store.actorForSession(mine.token), null);
    assert.equal(store.actorForSession(theirs.token)?.id, other.id);
    assert.throws(() => store.useLink({ token: link.token, password: 'yet another one' }), { code: 'used-link' });
  } finally { cleanup(); }
});

test('each kind of link is refused once it has expired, and an unknown link or a short password spends nothing', () => {
  const { store, person, machine, advance, cleanup } = accountsFixture();
  try {
    const other = store.createActor({ kind: 'human', name: 'Other' });
    store.setEmail(other.id, 'other@example.com');
    const setup = store.makeLink({ purpose: 'setup', email: 'p@example.com', actor: person.id, madeBy: machine.id });
    const invite = store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: person.id });
    const reset = store.makeLink({ purpose: 'reset', email: 'other@example.com' });

    assert.throws(() => store.useLink({ token: 'no-such-link', password: 'a long password' }), { code: 'unknown-link' });
    assert.throws(() => store.useLink({ token: undefined, password: 'a long password' }), { code: 'unknown-link' });
    // A short password is refused before the link is looked at, so the link still works.
    assert.throws(() => store.useLink({ token: reset.token, password: 'short' }), { code: 'weak-password' });

    advance(HOUR);
    assert.throws(() => store.useLink({ token: reset.token, password: 'a long password' }), { code: 'expired-link' });
    advance(7 * DAY - HOUR - 1);
    assert.equal(store.useLink({ token: setup.token, password: 'a long password' }).purpose, 'setup');
    advance(1);
    assert.throws(() => store.useLink({ token: invite.token, password: 'a long password', name: 'Late' }), { code: 'expired-link' });
    assert.equal(store.actorForEmail('new@example.com'), null);
    assert.throws(() => store.makeLink({ purpose: 'forgot', email: 'p@example.com', madeBy: person.id }), { code: 'bad-link' });
    assert.throws(() => store.makeLink({ purpose: 'invite', email: 'x@example.com' }), { code: 'unknown-actor' });
  } finally { cleanup(); }
});

test('linkInfo says what a link is for without spending it, and refuses as useLink does', () => {
  const { store, person, machine, advance, cleanup } = accountsFixture();
  try {
    const setup = store.makeLink({ purpose: 'setup', email: 'P@Example.com', actor: person.id, madeBy: machine.id });
    assert.deepEqual(store.linkInfo(setup.token), { purpose: 'setup', email: 'p@example.com', expiresAt: setup.expiresAt });
    assert.deepEqual(store.linkInfo(setup.token).email, 'p@example.com', 'asking twice spends nothing');
    assert.throws(() => store.linkInfo('no-such-link'), { code: 'unknown-link' });
    assert.throws(() => store.linkInfo(undefined), { code: 'unknown-link' });
    store.useLink({ token: setup.token, password: 'a long password' });
    assert.throws(() => store.linkInfo(setup.token), { code: 'used-link' });
    const invite = store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: person.id });
    advance(7 * DAY);
    assert.throws(() => store.linkInfo(invite.token), { code: 'expired-link' });
  } finally { cleanup(); }
});

test('cancelLink withdraws an unused link for good, and leaves a used one as the record', () => {
  const { store, person, machine, cleanup } = accountsFixture();
  try {
    const link = store.makeLink({ purpose: 'setup', email: 'p@example.com', actor: person.id, madeBy: machine.id });
    assert.equal(store.cancelLink(link.token), true);
    assert.throws(() => store.useLink({ token: link.token, password: 'a long password' }), { code: 'unknown-link' });
    assert.equal(store.emailOf(person.id), null);
    assert.equal(store.cancelLink(link.token), false);
    assert.equal(store.cancelLink(undefined), false);
    const used = store.makeLink({ purpose: 'setup', email: 'p@example.com', actor: person.id, madeBy: machine.id });
    store.useLink({ token: used.token, password: 'a long password' });
    assert.equal(store.cancelLink(used.token), false);
    assert.throws(() => store.linkInfo(used.token), { code: 'used-link' });
  } finally { cleanup(); }
});

test('no password, session token or link token is ever in the database file, only their hashes', () => {
  const { dir, path, store, person, machine } = accountsFixture();
  try {
    const setup = store.makeLink({ purpose: 'setup', email: 'p@example.com', actor: person.id, madeBy: machine.id });
    store.useLink({ token: setup.token, password: 'setup password xyz' });
    store.setPassword(person.id, 'changed password xyz');
    const session = store.startSession(person.id);
    const invite = store.makeLink({ purpose: 'invite', email: 'n@example.com', madeBy: person.id });
    const reset = store.makeLink({ purpose: 'reset', email: 'p@example.com' });
    store.close();

    const raw = rawBytes(path);
    for (const secret of ['setup password xyz', 'changed password xyz', session.token, setup.token, invite.token, reset.token]) {
      assert.ok(!raw.includes(secret), 'a raw secret is in the database file');
    }
    const db = new DatabaseSync(path);
    try {
      const sha = (t) => createHash('sha256').update(t).digest('hex');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(sha(session.token)).n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account_links WHERE token_hash IN (?, ?, ?)').get(sha(setup.token), sha(invite.token), sha(reset.token)).n, 3);
      assert.match(db.prepare('SELECT password_hash FROM actors WHERE id = ?').get(person.id).password_hash, /^scrypt\$\d+\$\d+\$\d+\$[\w-]+\$[\w-]+$/);
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('two people with the same password get different stored hashes (a salt each)', () => {
  const { path, store, person, cleanup } = accountsFixture();
  try {
    const other = store.createActor({ kind: 'human', name: 'Other' });
    store.setPassword(person.id, 'the very same one');
    store.setPassword(other.id, 'the very same one');
    const db = new DatabaseSync(path);
    try {
      const [a, b] = db.prepare('SELECT password_hash FROM actors WHERE id IN (?, ?)').all(person.id, other.id).map((r) => r.password_hash);
      assert.notEqual(a, b);
    } finally { db.close(); }
  } finally { cleanup(); }
});

test('today\'s database gains emails, passwords, sessions and links, and every existing row is unchanged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'old.db');
  try {
    // The shape the live tracker has before this change.
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE actors (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('human', 'machine')), name TEXT NOT NULL, token_hash TEXT);
      CREATE TABLE projects (slug TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL UNIQUE, operator INTEGER REFERENCES actors(id),
        next_number INTEGER NOT NULL DEFAULT 1, url TEXT, logo TEXT, owner INTEGER REFERENCES actors(id));
      CREATE TABLE tickets (id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(slug), number INTEGER NOT NULL, name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, priority TEXT, tags TEXT NOT NULL DEFAULT '[]', assignee INTEGER REFERENCES actors(id),
        loop_note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, UNIQUE (project, number));
      CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket TEXT NOT NULL REFERENCES tickets(id), parent INTEGER REFERENCES comments(id),
        author INTEGER NOT NULL REFERENCES actors(id), body TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE stage_colours (status TEXT PRIMARY KEY, colour TEXT NOT NULL);
      CREATE UNIQUE INDEX actors_by_token ON actors (token_hash);
      INSERT INTO actors (kind, name, token_hash) VALUES ('human', 'Dane', 'aaaa'), ('machine', 'Loop', 'bbbb');
      INSERT INTO projects (slug, name, prefix, operator, next_number, owner) VALUES ('old', 'Old', 'OL', 1, 2, 1);
      INSERT INTO tickets (id, project, number, name, status, created_at, updated_at, version)
        VALUES ('OL-1', 'old', 1, 'First', 'queued', '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z', 3);
      INSERT INTO comments (ticket, author, body, created_at) VALUES ('OL-1', 2, 'a note', '2026-10-02T00:00:00.000Z');
      INSERT INTO stage_colours (status, colour) VALUES ('queued', '#2b9cf2');
    `);
    const before = Object.fromEntries(['actors', 'projects', 'tickets', 'comments', 'stage_colours']
      .map((t) => [t, old.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
    old.close();

    // Opening it adds the columns and tables; a second opening adds nothing twice.
    openStore(path).close();
    const store = openStore(path);
    let link;
    try {
      assert.deepEqual(store.getActor(1), { id: 1, kind: 'human', name: 'Dane' });
      assert.equal(store.emailOf(1), null);
      link = store.makeLink({ purpose: 'setup', email: 'dane@example.com', actor: 1, madeBy: 2 });
    } finally { store.close(); }

    const raw = new DatabaseSync(path);
    try {
      assert.deepEqual(raw.prepare('PRAGMA table_info(actors)').all().map((c) => c.name), ['id', 'kind', 'name', 'token_hash', 'email', 'password_hash', 'site_url', 'acts_for', 'allowed']);
      assert.deepEqual(raw.prepare('SELECT id, kind, name, token_hash FROM actors ORDER BY id').all(), before.actors);
      assert.deepEqual(raw.prepare('SELECT slug, name, prefix, operator, next_number, url, logo, owner FROM projects ORDER BY rowid').all(), before.projects);
      // Tickets also gain place (SP-249), empty; every old column is unchanged.
      assert.deepEqual(raw.prepare('SELECT * FROM tickets ORDER BY rowid').all().map((r) => ({ ...r })),
        before.tickets.map((r) => ({ ...r, place: null, type: null, started_by: null, outcome: null, suggest_run: null, suggest_at: null, suggest_places: null })), 'tickets');
      for (const t of ['comments', 'stage_colours']) {
        assert.deepEqual(raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all(), before[t], t);
      }
    } finally { raw.close(); }

    // Dane's existing actor takes the setup link, so his history stays his.
    const again = openStore(path);
    try {
      assert.equal(again.useLink({ token: link.token, password: 'dane first password' }).actor.id, 1);
      assert.equal(again.checkPassword({ email: 'dane@example.com', password: 'dane first password' })?.id, 1);
      assert.equal(again.listComments('OL-1')[0].author, 2);
      assert.equal(again.getProject('old').owner, 1);
    } finally { again.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a US phone number typed any usual way comes out in international form; anything else is not a phone', () => {
  for (const typed of ['(801) 555-0123', '801.555.0123', '801 555 0123', '8015550123', '18015550123', '1-801-555-0123', '1 (801) 555-0123', '+1 801 555 0123', '+18015550123']) {
    assert.equal(normalizePhone(typed), '+18015550123', typed);
  }
  assert.equal(normalizePhone('+44 20 7946 0000'), '+442079460000', 'another country with its + is kept');
  for (const typed of ['801 555 012', '28015550123', '440 2079 460000', '801 CALL NOW', '', null, 8015550123]) {
    assert.equal(normalizePhone(typed), null, String(typed));
  }
});

// ── Attachments (SP-140) ─────────────────────────────────────────────────────

test('a project\'s attachments list every file on its tickets, newest first, with the ticket and adder named, and never another project\'s', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const t1 = store.fileTicket({ project: 'alpha', actor: human.id, name: 'First task', status: 'requested' });
    const t2 = store.fileTicket({ project: 'alpha', actor: human.id, name: 'Second task', status: 'requested' });
    const other = store.fileTicket({ project: 'beta', actor: human.id, name: 'Elsewhere', status: 'requested' });
    assert.deepEqual(store.listProjectAttachments('alpha'), [], 'none yet');
    const a = store.addAttachment({ ticket: t1.id, name: 'a.txt', type: 'text/plain', bytes: new Uint8Array([65]), actor: human.id });
    const b = store.addAttachment({ ticket: t2.id, name: 'b.png', type: 'image/png', bytes: new Uint8Array([1, 2]), actor: human.id });
    store.addAttachment({ ticket: other.id, name: 'c.txt', type: 'text/plain', bytes: new Uint8Array([67]), actor: human.id });
    const list = store.listProjectAttachments('alpha');
    assert.deepEqual(list.map((x) => [x.name, x.ticket, x.ticketName]), [['b.png', t2.id, 'Second task'], ['a.txt', t1.id, 'First task']]);
    assert.deepEqual(list[1], { ...a, ticketName: 'First task', addedByName: human.name });
    assert.equal(list[0].size, b.size);
    assert.equal(list.some((x) => 'bytes' in x), false, 'never the bytes');
    assert.deepEqual(store.listProjectAttachments('nope'), []);
  } finally { cleanup(); }
});

test('an attachment is kept with its name, type, size and bytes, and comes back byte for byte', () => {
  const { path, store, human, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: human.id, name: 'x', status: 'requested' });
    const bytes = Buffer.from([0, 1, 2, 255, 254, 10, 13]);
    const a = store.addAttachment({ ticket: t.id, name: 'C:\\Users\\dane\\shot "1".png', type: 'image/PNG; charset=x', bytes, actor: human.id });
    assert.deepEqual(a, { id: a.id, ticket: t.id, name: 'shot 1.png', type: 'image/png', size: 7, addedBy: human.id, createdAt: a.createdAt });
    const b = store.addAttachment({ ticket: t.id, name: 'notes', type: '<script>', bytes: new Uint8Array([65]), actor: human.id });
    assert.equal(b.type, 'application/octet-stream', 'a type that is not type/subtype is kept as the generic one');
    assert.deepEqual(store.listAttachments(t.id).map((x) => x.name), ['shot 1.png', 'notes']);
    assert.ok(store.getAttachment(t.id, a.id).bytes.equals(bytes));
    assert.equal(store.getAttachment('AL-99', a.id), null, 'another ticket never reaches it');
    // It is in the database file itself, so the backup copies it.
    const db = new DatabaseSync(path, { readOnly: true });
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM attachments').get().n, 2); } finally { db.close(); }
  } finally { cleanup(); }
});

test('an attachment that is empty, too large, nameless or on an unknown ticket is refused and nothing is kept', () => {
  const { store, human, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: human.id, name: 'x', status: 'requested' });
    const add = (over) => () => store.addAttachment({ ticket: t.id, name: 'a.txt', type: 'text/plain', bytes: Buffer.from('a'), actor: human.id, ...over });
    assert.throws(add({ bytes: Buffer.alloc(0) }), { code: 'empty-file' });
    assert.throws(add({ bytes: Buffer.alloc(MAX_ATTACHMENT + 1) }), { code: 'too-large' });
    assert.throws(add({ bytes: 'text' }), { code: 'bad-file' });
    for (const name of ['', '   ', '/', '..', 42]) assert.throws(add({ name }), { code: 'bad-name' });
    assert.throws(add({ ticket: 'AL-99' }), { code: 'unknown-ticket' });
    assert.throws(add({ actor: 999 }), { code: 'unknown-actor' });
    assert.deepEqual(store.listAttachments(t.id), []);
    assert.equal(add({ bytes: Buffer.alloc(MAX_ATTACHMENT) })().size, MAX_ATTACHMENT);
  } finally { cleanup(); }
});

test('deleting an unstarted ticket takes its attachments with it; a started one keeps them', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: human.id, name: 'x', status: 'requested' });
    store.addAttachment({ ticket: t.id, name: 'a.txt', type: 'text/plain', bytes: Buffer.from('a'), actor: human.id });
    store.deleteTicket(t.id, { actor: human.id });
    assert.deepEqual(store.listAttachments(t.id), []);
    const started = store.fileTicket({ project: 'alpha', actor: human.id, name: 'y', status: 'building' });
    store.addAttachment({ ticket: started.id, name: 'b.txt', type: 'text/plain', bytes: Buffer.from('b'), actor: machine.id });
    assert.throws(() => store.deleteTicket(started.id, { actor: human.id }), { code: 'not-deletable' });
    assert.equal(store.listAttachments(started.id).length, 1);
  } finally { cleanup(); }
});

/** An event's who, what and change, without its id and time. */
const eventOf = (e) => ({ actor: e.actor, field: e.field, from: e.from, to: e.to });

test('renaming an attachment changes its name only, under the upload\'s rules, and its ticket\'s history names who did it (SP-177)', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: human.id, name: 'x', status: 'requested' });
    const a = store.addAttachment({ ticket: t.id, name: 'a.txt', type: 'text/plain', bytes: Buffer.from('abc'), actor: machine.id });
    const before = store.listEvents(t.id).length;
    const r = store.renameAttachment({ ticket: t.id, id: a.id, name: 'C:\\docs\\Plan "v2".txt', actor: human.id });
    assert.deepEqual(r, { ...a, name: 'Plan v2.txt', changed: true }, 'the same cleaning as an upload; nothing else moves');
    assert.deepEqual(store.listAttachments(t.id).map((x) => x.name), ['Plan v2.txt']);
    assert.ok(store.getAttachment(t.id, a.id).bytes.equals(Buffer.from('abc')), 'the bytes are untouched');
    const events = store.listEvents(t.id);
    assert.equal(events.length, before + 1);
    assert.deepEqual(eventOf(events.at(-1)), { actor: human.id, field: 'attachment', from: 'a.txt', to: 'Plan v2.txt' });
    // The same name again changes nothing and records nothing.
    assert.equal(store.renameAttachment({ ticket: t.id, id: a.id, name: 'Plan v2.txt', actor: human.id }).changed, false);
    assert.equal(store.listEvents(t.id).length, before + 1);
    // Refusals change nothing.
    for (const name of ['', '   ', '/', '..', 42]) {
      assert.throws(() => store.renameAttachment({ ticket: t.id, id: a.id, name, actor: human.id }), { code: 'bad-name' }, String(name));
    }
    const other = store.fileTicket({ project: 'alpha', actor: human.id, name: 'y', status: 'requested' });
    assert.throws(() => store.renameAttachment({ ticket: other.id, id: a.id, name: 'b.txt', actor: human.id }), { code: 'unknown-attachment' }, 'another ticket never reaches it');
    assert.throws(() => store.renameAttachment({ ticket: t.id, id: 999, name: 'b.txt', actor: human.id }), { code: 'unknown-attachment' });
    assert.throws(() => store.renameAttachment({ ticket: 'AL-99', id: a.id, name: 'b.txt', actor: human.id }), { code: 'unknown-ticket' });
    assert.throws(() => store.renameAttachment({ ticket: t.id, id: a.id, name: 'b.txt', actor: 999 }), { code: 'unknown-actor' });
    assert.deepEqual(store.listAttachments(t.id).map((x) => x.name), ['Plan v2.txt']);
    assert.equal(store.listEvents(t.id).length, before + 1);
  } finally { cleanup(); }
});

test('removing an attachment deletes it and its bytes, and its ticket\'s history names the file and who removed it (SP-177)', () => {
  const { path, store, human, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: human.id, name: 'x', status: 'building' });
    const a = store.addAttachment({ ticket: t.id, name: 'a.txt', type: 'text/plain', bytes: Buffer.from('a'), actor: human.id });
    const b = store.addAttachment({ ticket: t.id, name: 'b.txt', type: 'text/plain', bytes: Buffer.from('b'), actor: human.id });
    const other = store.fileTicket({ project: 'alpha', actor: human.id, name: 'y', status: 'requested' });
    assert.throws(() => store.removeAttachment({ ticket: other.id, id: a.id, actor: human.id }), { code: 'unknown-attachment' }, 'another ticket never reaches it');
    assert.throws(() => store.removeAttachment({ ticket: t.id, id: a.id, actor: 999 }), { code: 'unknown-actor' });
    assert.equal(store.listAttachments(t.id).length, 2, 'refusals remove nothing');
    assert.deepEqual(store.removeAttachment({ ticket: t.id, id: a.id, actor: human.id }), a);
    assert.deepEqual(store.listAttachments(t.id).map((x) => x.id), [b.id], 'only that one goes, from a started ticket too');
    assert.equal(store.getAttachment(t.id, a.id), null);
    assert.deepEqual(eventOf(store.listEvents(t.id).at(-1)), { actor: human.id, field: 'attachment', from: 'a.txt', to: null });
    assert.throws(() => store.removeAttachment({ ticket: t.id, id: a.id, actor: human.id }), { code: 'unknown-attachment' }, 'twice is refused');
    assert.deepEqual(store.listProjectAttachments('alpha').map((x) => x.id), [b.id]);
    const db = new DatabaseSync(path, { readOnly: true });
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM attachments').get().n, 1, 'the bytes are gone from the file'); } finally { db.close(); }
  } finally { cleanup(); }
});

// ── Context documents (SP-176) ──────────────────────────────────────────────

test('a context document is kept on its project with its name, type, size and adder, comes back byte for byte, and never shows on another project', () => {
  const { path, store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.listProjectDocs('alpha'), [], 'none yet');
    const bytes = Buffer.from([0, 1, 2, 255, 254, 10, 13]);
    const a = store.addProjectDoc({ project: 'alpha', name: 'C:\\Users\\dane\\brief "1".pdf', type: 'application/PDF; x=1', bytes, actor: human.id });
    assert.deepEqual(a, { id: a.id, project: 'alpha', name: 'brief 1.pdf', type: 'application/pdf', size: 7, addedBy: human.id, createdAt: a.createdAt, addedByName: 'Operator' });
    const b = store.addProjectDoc({ project: 'alpha', name: 'notes.txt', type: 'text/plain', bytes: Buffer.from('hi'), actor: machine.id });
    store.addProjectDoc({ project: 'beta', name: 'theirs.txt', type: 'text/plain', bytes: Buffer.from('x'), actor: human.id });
    const list = store.listProjectDocs('alpha');
    assert.deepEqual(list.map((d) => [d.name, d.addedByName]), [['notes.txt', 'Loop'], ['brief 1.pdf', 'Operator']], 'newest first, adder named');
    assert.deepEqual(list[1], a);
    assert.equal(list.some((d) => 'bytes' in d), false, 'never the bytes');
    assert.deepEqual(store.listProjectDocs('beta').map((d) => d.name), ['theirs.txt']);
    assert.ok(store.getProjectDoc('alpha', a.id).bytes.equals(bytes));
    assert.equal(store.getProjectDoc('beta', a.id), null, 'another project never reaches it');
    assert.equal(store.getProjectDoc('alpha', 999), null);
    assert.equal(b.size, 2);
    // It is in the database file itself, so the backup copies it.
    const db = new DatabaseSync(path, { readOnly: true });
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM project_docs').get().n, 3); } finally { db.close(); }
  } finally { cleanup(); }
});

test('a context document that is empty, too large, nameless, on an unknown project or by an unknown actor is refused and nothing is kept', () => {
  const { store, human, cleanup } = fixture();
  try {
    const add = (over) => () => store.addProjectDoc({ project: 'alpha', name: 'a.txt', type: 'text/plain', bytes: Buffer.from('a'), actor: human.id, ...over });
    assert.throws(add({ bytes: Buffer.alloc(0) }), { code: 'empty-file', message: 'a.txt is empty; there is nothing to upload.' });
    assert.throws(add({ bytes: Buffer.alloc(MAX_ATTACHMENT + 1) }), { code: 'too-large', message: 'a.txt is over 10 MB; upload a smaller file.' });
    assert.throws(add({ bytes: 'text' }), { code: 'bad-file' });
    for (const name of ['', '   ', '/', '..', 42]) assert.throws(add({ name }), { code: 'bad-name' });
    assert.throws(add({ project: 'nope' }), { code: 'unknown-project' });
    assert.throws(add({ actor: 999 }), { code: 'unknown-actor' });
    assert.deepEqual(store.listProjectDocs('alpha'), []);
    assert.equal(add({ bytes: Buffer.alloc(MAX_ATTACHMENT) })().size, MAX_ATTACHMENT, 'exactly 10 MB still goes in');
  } finally { cleanup(); }
});

test('removing a context document takes it off its project only; an unknown one, or one on another project, is refused and nothing changes', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const a = store.addProjectDoc({ project: 'alpha', name: 'a.txt', type: 'text/plain', bytes: Buffer.from('a'), actor: human.id });
    const keep = store.addProjectDoc({ project: 'alpha', name: 'b.txt', type: 'text/plain', bytes: Buffer.from('b'), actor: human.id });
    const theirs = store.addProjectDoc({ project: 'beta', name: 'c.txt', type: 'text/plain', bytes: Buffer.from('c'), actor: human.id });
    assert.throws(() => store.removeProjectDoc({ project: 'alpha', id: theirs.id, actor: human.id }), { code: 'unknown-doc' });
    assert.throws(() => store.removeProjectDoc({ project: 'alpha', id: 999, actor: human.id }), { code: 'unknown-doc' });
    assert.throws(() => store.removeProjectDoc({ project: 'alpha', id: a.id, actor: 999 }), { code: 'unknown-actor' });
    assert.equal(store.listProjectDocs('alpha').length, 2, 'no refusal removed anything');
    const gone = store.removeProjectDoc({ project: 'alpha', id: a.id, actor: human.id });
    assert.equal(gone.name, 'a.txt');
    assert.deepEqual(store.listProjectDocs('alpha').map((d) => d.id), [keep.id]);
    assert.equal(store.getProjectDoc('alpha', a.id), null);
    assert.equal(store.listProjectDocs('beta').length, 1);
  } finally { cleanup(); }
});

test('a project that still holds context documents is not deleted (has-docs); once they are removed, it is', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const d = store.addProjectDoc({ project: 'beta', name: 'a.txt', type: 'text/plain', bytes: Buffer.from('a'), actor: human.id });
    assert.throws(() => store.deleteProject('beta'), { code: 'has-docs', docs: 1, message: /BE has 1 context document; remove it on the Docs page/ });
    assert.ok(store.getProject('beta'), 'still there');
    store.removeProjectDoc({ project: 'beta', id: d.id, actor: human.id });
    assert.deepEqual(store.deleteProject('beta'), { slug: 'beta', prefix: 'BE' });
  } finally { cleanup(); }
});

test('markSeen and unseenCount: per person, never their own comments, a mark never moves back, a deleted ticket takes its marks (SP-163)', () => {
  const store = openStore(':memory:');
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'bus', name: 'Bus', prefix: 'B' });
  const t = store.fileTicket({ project: 'bus', actor: loop.id, name: 'Team chat', status: 'queued' });
  assert.equal(store.unseenCount({ actor: dane.id, ticket: t.id }), 0);
  store.postComment({ ticket: t.id, author: loop.id, body: 'one' });
  store.postComment({ ticket: t.id, author: dane.id, body: 'mine' });
  store.postComment({ ticket: t.id, author: loop.id, body: 'two' });
  assert.equal(store.unseenCount({ actor: dane.id, ticket: t.id }), 2, 'his own comment never counts');
  const mark = store.markSeen({ actor: dane.id, ticket: t.id });
  assert.equal(mark.ticket, t.id);
  assert.equal(store.unseenCount({ actor: dane.id, ticket: t.id }), 0);
  assert.equal(store.unseenCount({ actor: loop.id, ticket: t.id }), 1, "another person's mark is theirs");
  store.postComment({ ticket: t.id, author: loop.id, body: 'three' });
  assert.equal(store.unseenCount({ actor: dane.id, ticket: t.id }), 1);
  assert.ok(store.markSeen({ actor: dane.id, ticket: t.id }).comment > mark.comment);
  assert.throws(() => store.markSeen({ actor: dane.id, ticket: 'B-99' }), /B-99/);
  store.deleteTicket(t.id, { actor: dane.id });
  assert.equal(store.unseenCount({ actor: dane.id, ticket: t.id }), 0);
  store.close();
});

test('pipeline controls: every one reads as its default until the operator changes it, each change logged, read back and kept per project (SP-224)', () => {
  const { store, human, path, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    const read = (p, key) => store.pipelineSettings(p).find((c) => c.key === key);
    assert.deepEqual(read('alpha', 'wake.loop-build'), { ...read('alpha', 'wake.loop-build'), value: '1800', isDefault: true });
    assert.equal(read('alpha', 'wake.relay').value, '600');
    assert.equal(read('alpha', 'wip-cap').value, '5');
    assert.equal(read('alpha', 'paused').value, 'off');
    assert.equal(read('alpha', 'model.loop-build').value, 'default');
    assert.deepEqual(store.pipelineSettingChanges('alpha'), []);

    const r = store.setPipelineSetting({ project: 'alpha', setting: 'wake.loop-build', value: 900, actor: human.id });
    assert.deepEqual(r, { setting: 'wake.loop-build', from: '1800', to: '900', changed: true });
    assert.equal(read('alpha', 'wake.loop-build').value, '900');
    assert.equal(read('alpha', 'wake.loop-build').isDefault, false);
    assert.equal(read('beta', 'wake.loop-build').value, '1800', 'another project keeps its own');
    const [row] = store.pipelineSettingChanges('alpha');
    assert.deepEqual({ ...row, id: 0 }, { id: 0, setting: 'wake.loop-build', label: 'loop-build wake time', from: '1800', to: '900', actor: human.id, at: row.at });
    assert.match(row.at, /^2026-10-26T12:00:/);

    // The same value again writes and logs nothing.
    assert.equal(store.setPipelineSetting({ project: 'alpha', setting: 'wake.loop-build', value: '900', actor: human.id }).changed, false);
    assert.equal(store.pipelineSettingChanges('alpha').length, 1);

    // Back to the default: no row stored, the change still logged, newest first.
    store.setPipelineSetting({ project: 'alpha', setting: 'wake.loop-build', value: '1800', actor: human.id });
    assert.equal(read('alpha', 'wake.loop-build').isDefault, true);
    const db = new DatabaseSync(path);
    try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pipeline_settings').get().n, 0); } finally { db.close(); }
    assert.deepEqual(store.pipelineSettingChanges('alpha').map((c) => [c.from, c.to]), [['900', '1800'], ['1800', '900']]);

    store.setPipelineSetting({ project: 'alpha', setting: 'paused.loop-review', value: true, actor: human.id });
    store.setPipelineSetting({ project: 'alpha', setting: 'model.loop-intake', value: 'claude-sonnet-5-5', actor: human.id });
    store.setPipelineSetting({ project: 'alpha', setting: 'wip-cap', value: '3', actor: human.id });
    assert.equal(read('alpha', 'paused.loop-review').value, 'on');
    assert.equal(read('alpha', 'model.loop-intake').value, 'claude-sonnet-5-5');
    assert.equal(read('alpha', 'wip-cap').value, '3');
  } finally { cleanup(); }
});

test('a project\'s own lanes: kept in order, checked with the config\'s rule, each one a pause switch of that project only; a dropped lane takes its switch with it (SP-401)', () => {
  const { store, human, machine, path, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    const keys = (p) => store.pipelineSettings(p).map((c) => c.key);
    const builtIn = keys('alpha');
    assert.deepEqual(store.projectLanes('alpha'), []);
    assert.deepEqual(store.setProjectLanes({ project: 'alpha', lanes: ['loop-handoff'], actor: machine.id }),
      { project: 'alpha', lanes: ['loop-handoff'], added: ['loop-handoff'], removed: [], changed: true });
    assert.equal(store.setProjectLanes({ project: 'alpha', lanes: ['loop-handoff'], actor: human.id }).changed, false, 'the operator may send them too');
    assert.deepEqual(keys('alpha').filter((k) => !builtIn.includes(k)), ['paused.loop-handoff']);
    assert.deepEqual(keys('beta'), builtIn, 'another project is untouched');
    assert.throws(() => store.setPipelineSetting({ project: 'beta', setting: 'paused.loop-handoff', value: 'on', actor: human.id }), { code: 'unknown-setting' });

    store.setPipelineSetting({ project: 'alpha', setting: 'paused.loop-handoff', value: 'on', actor: human.id });
    assert.equal(store.pipelineSettings('alpha').find((c) => c.key === 'paused.loop-handoff').value, 'on');
    const [row] = store.pipelineSettingChanges('alpha');
    assert.deepEqual([row.setting, row.label, row.from, row.to, row.actor], ['paused.loop-handoff', 'loop-handoff paused', 'off', 'on', human.id]);

    // Refused, nothing written: a bad name, a name twice, a built-in seat's name, someone else.
    const other = store.createActor({ kind: 'human', name: 'Someone Else' });
    assert.throws(() => store.setProjectLanes({ project: 'alpha', lanes: ['Loop_Handoff'], actor: machine.id }), { code: 'bad-lanes', message: /is not a lane name/ });
    assert.throws(() => store.setProjectLanes({ project: 'alpha', lanes: ['a-b', 'a-b'], actor: machine.id }), { code: 'bad-lanes', message: /twice/ });
    assert.throws(() => store.setProjectLanes({ project: 'alpha', lanes: ['loop-build'], actor: machine.id }), { code: 'bad-lanes', message: /is taken/ });
    assert.throws(() => store.setProjectLanes({ project: 'alpha', lanes: 'loop-handoff', actor: machine.id }), { code: 'bad-lanes' });
    assert.throws(() => store.setProjectLanes({ project: 'alpha', lanes: [], actor: other.id }), { code: 'not-allowed' });
    assert.throws(() => store.setProjectLanes({ project: 'nope', lanes: [], actor: machine.id }), { code: 'unknown-project' });
    assert.deepEqual(store.projectLanes('alpha'), ['loop-handoff']);

    // Dropped: the switch goes, and its stored value with it; the log stays.
    assert.deepEqual(store.setProjectLanes({ project: 'alpha', lanes: [], actor: machine.id }),
      { project: 'alpha', lanes: [], added: [], removed: ['loop-handoff'], changed: true });
    assert.deepEqual(keys('alpha'), builtIn);
    const db = new DatabaseSync(path);
    try { assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pipeline_settings WHERE setting = 'paused.loop-handoff'").get().n, 0); } finally { db.close(); }
    assert.equal(store.pipelineSettingChanges('alpha')[0].setting, 'paused.loop-handoff');
    store.setProjectLanes({ project: 'alpha', lanes: ['loop-handoff'], actor: machine.id });
    assert.equal(store.pipelineSettings('alpha').find((c) => c.key === 'paused.loop-handoff').value, 'off', 'listed again, it starts from the default');
  } finally { cleanup(); }
});

test('pipeline controls: only the project\'s operator, as a person, may change one; a bad value is refused in plain words; nothing is written or logged (SP-224)', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const other = store.createActor({ kind: 'human', name: 'Someone Else' });
    const set = (setting, value, actor = human.id) => store.setPipelineSetting({ project: 'alpha', setting, value, actor });
    assert.throws(() => set('wake.loop-build', 900, other.id), { code: 'not-operator', message: /only Alpha's operator/ });
    assert.throws(() => set('wake.loop-build', 900, machine.id), { code: 'not-operator' });
    assert.throws(() => set('wake.loop-build', 30), { code: 'bad-setting', message: /loop-build wake time must be a whole number from 60 to 86,400 seconds; "30" is not/ });
    assert.throws(() => set('wake.relay', 86401), { code: 'bad-setting' });
    assert.throws(() => set('wake.relay', '90.5'), { code: 'bad-setting' });
    assert.throws(() => set('wip-cap', 0), { code: 'bad-setting', message: /work-in-progress cap must be a whole number from 1 to 50/ });
    assert.throws(() => set('wip-cap', 51), { code: 'bad-setting' });
    assert.throws(() => set('model.loop-build', 'gpt-9'), { code: 'bad-setting', message: /not on the list/ });
    assert.throws(() => set('model.relay', 'default'), { code: 'unknown-setting' }, 'the relay runs no model');
    assert.throws(() => set('paused', 'maybe'), { code: 'bad-setting', message: /on or off/ });
    assert.throws(() => set('wake.nowhere', 900), { code: 'unknown-setting' });
    assert.throws(() => store.setPipelineSetting({ project: 'nope', setting: 'wip-cap', value: 3, actor: human.id }), { code: 'unknown-project' });
    assert.ok(store.pipelineSettings('alpha').every((c) => c.isDefault));
    assert.deepEqual(store.pipelineSettingChanges('alpha'), []);
  } finally { cleanup(); }
});

test('deleting a project takes its pipeline controls and their log with it (SP-224)', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    store.setPipelineSetting({ project: 'beta', setting: 'wip-cap', value: 3, actor: human.id });
    store.deleteProject('beta');
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    assert.equal(store.pipelineSettings('beta').find((c) => c.key === 'wip-cap').value, '5');
    assert.deepEqual(store.pipelineSettingChanges('beta'), []);
  } finally { cleanup(); }
});

test('Spirality releases: each project\'s record, newest first, named and read back; naming the one it runs writes nothing (SP-265)', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    assert.deepEqual(store.projectReleases('alpha'), [], 'none named yet');
    const first = store.nameRelease({ project: 'alpha', release: 'release-1', actor: machine.id, ownProject: 'beta' });
    assert.deepEqual(first, { project: 'alpha', from: null, to: 'release-1', changed: true });
    const second = store.nameRelease({ project: 'alpha', release: ' release-3 ', actor: human.id, ownProject: 'beta' });
    assert.deepEqual(second, { project: 'alpha', from: 'release-1', to: 'release-3', changed: true });
    const record = store.projectReleases('alpha');
    assert.deepEqual(record.map((r) => [r.release, r.actor]), [['release-3', human.id], ['release-1', machine.id]]);
    assert.match(record[0].at, /^2026-10-26T12:00:/);
    assert.deepEqual(store.nameRelease({ project: 'alpha', release: 'release-3', actor: machine.id, ownProject: 'beta' }),
      { project: 'alpha', from: 'release-3', to: 'release-3', changed: false });
    assert.equal(store.projectReleases('alpha').length, 2, 'nothing written for the release it already runs');
  } finally { cleanup(); }
});

test('Spirality releases: a roll-back names the earlier release again, going further back each time, and refuses when there is none (SP-265)', () => {
  const { store, machine, cleanup } = fixture();
  try {
    const back = () => store.rollBackRelease({ project: 'alpha', actor: machine.id, ownProject: 'spirality' });
    const name = (release) => store.nameRelease({ project: 'alpha', release, actor: machine.id, ownProject: 'spirality' });
    assert.throws(back, { code: 'nothing-to-roll-back-to', message: /no release named yet/ });
    name('release-1');
    assert.throws(back, { code: 'nothing-to-roll-back-to', message: /runs release-1, and no earlier release/ });
    name('release-2');
    name('release-3');
    assert.deepEqual(back(), { project: 'alpha', from: 'release-3', to: 'release-2', changed: true });
    assert.deepEqual(back(), { project: 'alpha', from: 'release-2', to: 'release-1', changed: true }, 'never bounces back to release-3');
    assert.throws(back, { code: 'nothing-to-roll-back-to' });
    assert.deepEqual(store.projectReleases('alpha').map((r) => r.release), ['release-1', 'release-2', 'release-3', 'release-2', 'release-1']);
  } finally { cleanup(); }
});

test('Spirality releases: Spirality\'s own project, a bad name, an unknown project and anyone but its operator or a loop are refused, writing nothing (SP-265)', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const other = store.createActor({ kind: 'human', name: 'Someone Else' });
    const name = (fields) => store.nameRelease({ project: 'alpha', release: 'release-1', actor: machine.id, ownProject: 'spirality', ...fields });
    assert.throws(() => name({ ownProject: 'alpha' }), { code: 'own-project', message: /Alpha is the tracker's home project: its lanes always run main/ });
    assert.throws(() => store.rollBackRelease({ project: 'alpha', actor: machine.id, ownProject: 'alpha' }), { code: 'own-project' });
    assert.throws(() => name({ ownProject: null }), { code: 'no-own-project' });
    for (const bad of ['release-0', 'release-01', 'Release-1', 'v1', '', 'release-1a']) {
      assert.throws(() => name({ release: bad }), { code: 'bad-release' }, bad);
    }
    assert.throws(() => name({ project: 'nope' }), { code: 'unknown-project' });
    assert.throws(() => name({ actor: other.id }), { code: 'not-allowed', message: /only Alpha's operator/ });
    assert.throws(() => name({ actor: 999 }), { code: 'unknown-actor' });
    assert.deepEqual(store.projectReleases('alpha'), []);
    assert.equal(name({ actor: human.id }).changed, true, 'the operator may');
  } finally { cleanup(); }
});

test('deleting a project takes its release record with it (SP-265)', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    store.nameRelease({ project: 'beta', release: 'release-2', actor: machine.id, ownProject: 'alpha' });
    store.deleteProject('beta');
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
    assert.deepEqual(store.projectReleases('beta'), []);
  } finally { cleanup(); }
});

// ── Topics (SP-243) ─────────────────────────────────────────────────────────

test('a topic is made on one project with its name, description and maker, listed newest first, and never shows on another project', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.listTopics('alpha'), [], 'none yet');
    const a = store.addTopic({ project: 'alpha', name: '  Login  ', description: ' Signing in. ', actor: human.id });
    assert.deepEqual(a, { id: a.id, project: 'alpha', name: 'Login', description: 'Signing in.', createdBy: human.id, createdByName: 'Operator', createdAt: a.createdAt, tickets: 0 });
    const b = store.addTopic({ project: 'alpha', name: 'Billing', actor: machine.id });
    assert.equal(b.description, '', 'a description may be left out');
    store.addTopic({ project: 'beta', name: 'Theirs', description: '', actor: human.id });
    assert.deepEqual(store.listTopics('alpha').map((t) => [t.name, t.createdByName]), [['Billing', 'Loop'], ['Login', 'Operator']], 'newest first, maker named');
    assert.deepEqual(store.listTopics('alpha')[1], a);
    assert.deepEqual(store.listTopics('beta').map((t) => t.name), ['Theirs']);
    assert.deepEqual(store.listTopics('nope'), []);
  } finally { cleanup(); }
});

test('a topic with no name, too long a name or description, on an unknown project or by an unknown actor is refused and nothing is kept', () => {
  const { store, human, cleanup } = fixture();
  try {
    const add = (over) => () => store.addTopic({ project: 'alpha', name: 'Login', description: '', actor: human.id, ...over });
    for (const name of ['', '   ', undefined, null, 42]) assert.throws(add({ name }), { code: 'bad-name', message: 'a topic needs a name; nothing was saved.' }, String(name));
    assert.throws(add({ name: 'x'.repeat(201) }), { code: 'bad-name' });
    assert.throws(add({ description: 'x'.repeat(5001) }), { code: 'bad-description' });
    assert.throws(add({ description: 42 }), { code: 'bad-description' });
    assert.throws(add({ project: 'nope' }), { code: 'unknown-project' });
    assert.throws(add({ actor: 999 }), { code: 'unknown-actor' });
    assert.deepEqual(store.listTopics('alpha'), []);
    assert.equal(add({ name: 'x'.repeat(200), description: 'y'.repeat(5000) })().name.length, 200, 'exactly at the limits still goes in');
  } finally { cleanup(); }
});

test('a deleted project takes its topics with it, so a project made later under the same slug starts with none', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.addTopic({ project: 'beta', name: 'Login', actor: human.id });
    assert.deepEqual(store.deleteProject('beta'), { slug: 'beta', prefix: 'BE' });
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.listTopics('beta'), []);
  } finally { cleanup(); }
});

// ── A project's saved tags (SP-309) ─────────────────────────────────────────

test("a project's tags are its saved tags and every tag on its tickets, each once, alphabetical with case aside, with how many tickets carry each", () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.listTags('alpha'), [], 'none yet');
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'One', status: 'queued', tags: ['tracker', 'Beta', 'tracker'] });
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Two', status: 'queued', tags: ['tracker'] });
    store.fileTicket({ project: 'beta', actor: machine.id, name: 'Theirs', status: 'queued', tags: ['theirs'] });
    const made = store.addTag({ project: 'alpha', name: '  design  ', description: ' Looks. ', actor: human.id });
    assert.deepEqual(made, { name: 'design', description: 'Looks.', createdBy: human.id, createdByName: 'Operator', createdAt: made.createdAt, count: 0 });
    const listed = store.listTags('alpha');
    assert.deepEqual(listed.map((t) => [t.name, t.count]), [['Beta', 1], ['design', 0], ['tracker', 2]], 'a ticket listing a tag twice counts once');
    assert.deepEqual(listed[1], made, 'a saved tag lists as addTag answered it');
    assert.deepEqual(listed[0], { name: 'Beta', description: '', createdBy: null, createdByName: null, createdAt: null, count: 1 }, 'a tag only in use has no maker');
    assert.deepEqual(store.listTags('beta').map((t) => t.name), ['theirs'], 'another project has its own list');
    assert.deepEqual(store.listTags('nope'), []);
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Three', status: 'queued', tags: ['design'] });
    assert.deepEqual(store.listTags('alpha').map((t) => [t.name, t.count, t.description]), [['Beta', 1, ''], ['design', 1, 'Looks.'], ['tracker', 2, '']], 'a saved tag in use is listed once, counted, keeping its description');
  } finally { cleanup(); }
});

test('a tag with no name, too long a name or description, a name already listed in any case, on an unknown project or by an unknown actor is refused and nothing is kept', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.fileTicket({ project: 'alpha', actor: machine.id, name: 'One', status: 'queued', tags: ['tracker'] });
    const add = (over) => () => store.addTag({ project: 'alpha', name: 'design', description: '', actor: human.id, ...over });
    for (const name of ['', '   ', undefined, null, 42]) assert.throws(add({ name }), { code: 'bad-name', message: 'a tag needs a name; nothing was saved.' }, String(name));
    assert.throws(add({ name: 'x'.repeat(101) }), { code: 'bad-name' });
    assert.throws(add({ description: 'x'.repeat(5001) }), { code: 'bad-description' });
    assert.throws(add({ description: 42 }), { code: 'bad-description' });
    assert.throws(add({ project: 'nope' }), { code: 'unknown-project' });
    assert.throws(add({ actor: 999 }), { code: 'unknown-actor' });
    assert.throws(add({ name: 'Tracker' }), { code: 'tag-exists', message: 'a tag named tracker already exists in Alpha; nothing was saved.' }, 'a tag in use, in another case');
    assert.deepEqual(store.listTags('alpha').map((t) => t.name), ['tracker'], 'nothing was kept');
    add()();
    for (const name of ['design', 'Design', ' DESIGN ']) assert.throws(add({ name }), { code: 'tag-exists' }, name);
    assert.deepEqual(store.listTags('alpha').map((t) => t.name), ['design', 'tracker']);
    assert.equal(add({ name: 'x'.repeat(100), description: 'y'.repeat(5000) })().name.length, 100, 'exactly at the limits still goes in');
  } finally { cleanup(); }
});

test('a deleted project takes its saved tags with it, so a project made later under the same slug starts with none', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.addTag({ project: 'beta', name: 'design', actor: human.id });
    assert.deepEqual(store.deleteProject('beta'), { slug: 'beta', prefix: 'BE' });
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.listTags('beta'), []);
  } finally { cleanup(); }
});

// ── Changing and deleting a topic (SP-308) ──────────────────────────────────

test("a topic's name and description change, either alone, with addTopic's limits; another project's topic is refused and nothing changes", () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const login = store.addTopic({ project: 'alpha', name: 'Login', description: 'Signing in.', actor: human.id });
    const theirs = store.addTopic({ project: 'beta', name: 'Theirs', actor: human.id });
    const renamed = store.changeTopic({ project: 'alpha', id: login.id, name: '  Sign-in  ', actor: human.id });
    assert.deepEqual([renamed.name, renamed.description], ['Sign-in', 'Signing in.'], 'a name alone keeps the description');
    const described = store.changeTopic({ project: 'alpha', id: login.id, description: ' ', actor: human.id });
    assert.deepEqual([described.name, described.description], ['Sign-in', ''], 'a description alone keeps the name, and may be blank');
    assert.deepEqual(store.listTopics('alpha')[0], described, 'read back as listed');
    const change = (over) => () => store.changeTopic({ project: 'alpha', id: login.id, actor: human.id, ...over });
    for (const name of ['', '   ', null, 42]) assert.throws(change({ name }), { code: 'bad-name' }, String(name));
    assert.throws(change({ name: 'x'.repeat(201) }), { code: 'bad-name' });
    assert.throws(change({ description: 'x'.repeat(5001) }), { code: 'bad-description' });
    assert.throws(change({ actor: 999 }), { code: 'unknown-actor' });
    for (const id of [theirs.id, 9999, 'x', 0]) assert.throws(change({ id, name: 'Mine' }), { code: 'unknown-topic' }, String(id));
    assert.throws(() => store.changeTopic({ project: 'beta', id: login.id, name: 'Mine', actor: human.id }), { code: 'unknown-topic' });
    assert.deepEqual(store.listTopics('alpha').map((t) => [t.name, t.description]), [['Sign-in', '']], 'nothing changed');
    assert.deepEqual(store.listTopics('beta').map((t) => t.name), ['Theirs']);
  } finally { cleanup(); }
});

test('deleting a topic takes it off every ticket carrying it, each with one topics event and a version step, and leaves other topics and projects alone', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const login = store.addTopic({ project: 'alpha', name: 'Login', actor: human.id });
    const billing = store.addTopic({ project: 'alpha', name: 'Billing', actor: human.id });
    const theirs = store.addTopic({ project: 'beta', name: 'Theirs', actor: human.id });
    const one = store.fileTicket({ project: 'alpha', actor: human.id, name: 'One', status: 'queued' });
    const two = store.fileTicket({ project: 'alpha', actor: human.id, name: 'Two', status: 'queued' });
    const three = store.fileTicket({ project: 'alpha', actor: human.id, name: 'Three', status: 'queued' });
    store.changeTicket(one.id, { actor: human.id, topics: [login.id, billing.id] });
    store.changeTicket(two.id, { actor: human.id, topics: [login.id] });
    store.changeTicket(three.id, { actor: human.id, topics: [billing.id] });
    assert.equal(store.listTopics('alpha').find((t) => t.id === login.id).tickets, 2, 'the list counts the tickets carrying it');
    const versions = new Map([one, two, three].map((t) => [t.id, store.getTicket(t.id).version]));
    assert.throws(() => store.removeTopic({ project: 'beta', id: login.id, actor: human.id }), { code: 'unknown-topic' });
    assert.throws(() => store.removeTopic({ project: 'alpha', id: theirs.id, actor: human.id }), { code: 'unknown-topic' });
    const gone = store.removeTopic({ project: 'alpha', id: login.id, actor: human.id });
    assert.deepEqual([gone.topic.name, gone.topic.tickets, gone.tickets], ['Login', 2, [one.id, two.id].sort()]);
    assert.deepEqual(store.listTopics('alpha').map((t) => t.name), ['Billing']);
    assert.deepEqual(store.listTopics('beta').map((t) => t.name), ['Theirs']);
    assert.deepEqual(store.ticketTopicsOf('alpha'), new Map([[one.id, [{ id: billing.id, name: 'Billing' }]], [three.id, [{ id: billing.id, name: 'Billing' }]]]));
    assert.equal(store.getTicket(one.id).version, versions.get(one.id) + 1);
    assert.equal(store.getTicket(two.id).version, versions.get(two.id) + 1);
    assert.equal(store.getTicket(three.id).version, versions.get(three.id), 'a ticket without it is untouched');
    const last = (id) => store.listEvents(id).filter((e) => e.field === 'topics').at(-1);
    assert.deepEqual([last(one.id).from, last(one.id).to], [JSON.stringify([login.id, billing.id].sort((a, b) => a - b)), JSON.stringify([billing.id])]);
    assert.deepEqual([last(two.id).from, last(two.id).to], [JSON.stringify([login.id]), '[]']);
    assert.throws(() => store.removeTopic({ project: 'alpha', id: login.id, actor: human.id }), { code: 'unknown-topic' }, 'gone is gone');
  } finally { cleanup(); }
});

// ── Renaming and deleting a tag (SP-310) ────────────────────────────────────

test('renaming a tag rewrites it on every ticket of the project carrying it, each with one tags event and a version step, and keeps or sets its description', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const one = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'One', status: 'queued', tags: ['tracker', 'ui'] });
    const two = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Two', status: 'queued', tags: ['ui'] });
    const three = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Three', status: 'queued', tags: ['tracker'] });
    const theirs = store.fileTicket({ project: 'beta', actor: machine.id, name: 'Theirs', status: 'queued', tags: ['ui'] });
    const versions = new Map([one, two, three, theirs].map((t) => [t.id, store.getTicket(t.id).version]));
    const renamed = store.renameTag({ project: 'alpha', name: 'ui', newName: '  page  ', actor: human.id });
    assert.deepEqual([renamed.tag.name, renamed.tag.count, renamed.tag.description, renamed.tickets], ['page', 2, '', [one.id, two.id]]);
    assert.deepEqual(store.listTags('alpha').map((t) => [t.name, t.count]), [['page', 2], ['tracker', 2]], 'the old name is gone');
    assert.deepEqual(store.getTicket(one.id).tags, ['tracker', 'page'], 'in the same place');
    assert.deepEqual(store.getTicket(two.id).tags, ['page']);
    assert.equal(store.getTicket(one.id).version, versions.get(one.id) + 1);
    assert.equal(store.getTicket(three.id).version, versions.get(three.id), 'a ticket without it is untouched');
    assert.deepEqual(store.getTicket(theirs.id).tags, ['ui'], "another project's tag of the same name is never touched");
    assert.equal(store.getTicket(theirs.id).version, versions.get(theirs.id));
    const last = store.listEvents(one.id).filter((e) => e.field === 'tags').at(-1);
    assert.deepEqual([last.from, last.to, last.actor], [JSON.stringify(['tracker', 'ui']), JSON.stringify(['tracker', 'page']), human.id]);

    const described = store.renameTag({ project: 'alpha', name: 'page', description: ' The page. ', actor: human.id });
    assert.deepEqual([described.tag.name, described.tag.description, described.tickets], ['page', 'The page.', []], 'a description alone touches no ticket');
    assert.equal(store.getTicket(one.id).version, versions.get(one.id) + 1);
    assert.equal(described.tag.createdBy, human.id, 'a tag only in use is saved when it is given a description');
    const recased = store.renameTag({ project: 'alpha', name: 'page', newName: 'Page', actor: human.id });
    assert.deepEqual([recased.tag.name, recased.tag.description, recased.tag.count], ['Page', 'The page.', 2], 'a change of case alone is a rename of the tag itself, keeping its saved description');
    const saved = store.addTag({ project: 'alpha', name: 'design', description: 'Looks.', actor: human.id });
    const moved = store.renameTag({ project: 'alpha', name: 'design', newName: 'style', actor: human.id });
    assert.deepEqual([moved.tag.name, moved.tag.description, moved.tag.createdAt, moved.tag.count, moved.tickets], ['style', 'Looks.', saved.createdAt, 0, []], 'a saved tag no ticket carries is renamed on the list');
  } finally { cleanup(); }
});

test('renaming a tag onto a name another tag has, in any case, is refused and nothing changes; so is an unknown tag, another project, a bad name or actor', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const one = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'One', status: 'queued', tags: ['ui'] });
    store.addTag({ project: 'alpha', name: 'design', actor: human.id });
    store.fileTicket({ project: 'beta', actor: machine.id, name: 'Theirs', status: 'queued', tags: ['other'] });
    const version = store.getTicket(one.id).version;
    const rename = (over) => () => store.renameTag({ project: 'alpha', name: 'ui', newName: 'page', actor: human.id, ...over });
    for (const newName of ['design', 'DESIGN', ' Design ']) {
      assert.throws(rename({ newName }), { code: 'tag-exists', message: 'a tag named design already exists in Alpha; nothing was changed.' }, newName);
    }
    for (const newName of ['', '   ', null, 42, '.', '..', 'x'.repeat(101)]) assert.throws(rename({ newName }), { code: 'bad-name' }, String(newName));
    assert.throws(rename({ description: 'x'.repeat(5001) }), { code: 'bad-description' });
    assert.throws(rename({ actor: 999 }), { code: 'unknown-actor' });
    for (const name of ['UI', 'nope', 'other', undefined, 7]) assert.throws(rename({ name }), { code: 'unknown-tag' }, String(name));
    assert.throws(rename({ project: 'beta' }), { code: 'unknown-tag' }, "a tag of another project");
    assert.throws(rename({ project: 'nope' }), { code: 'unknown-project' });
    assert.deepEqual(store.listTags('alpha').map((t) => [t.name, t.count]), [['design', 0], ['ui', 1]], 'nothing changed');
    assert.deepEqual(store.getTicket(one.id).tags, ['ui']);
    assert.equal(store.getTicket(one.id).version, version);
    assert.throws(() => store.addTag({ project: 'alpha', name: '..', actor: human.id }), { code: 'bad-name' }, 'addTag refuses a dot-only name too');
  } finally { cleanup(); }
});

test('deleting a tag takes it off every ticket of the project carrying it and off the saved list, each ticket with one tags event and a version step', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.addTag({ project: 'alpha', name: 'ui', description: 'Screens.', actor: human.id });
    const one = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'One', status: 'queued', tags: ['ui', 'tracker', 'ui'] });
    const two = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Two', status: 'queued', tags: ['ui'] });
    const three = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Three', status: 'queued', tags: ['tracker'] });
    const theirs = store.fileTicket({ project: 'beta', actor: machine.id, name: 'Theirs', status: 'queued', tags: ['ui'] });
    const versions = new Map([one, two, three, theirs].map((t) => [t.id, store.getTicket(t.id).version]));
    assert.throws(() => store.removeTag({ project: 'alpha', name: 'UI', actor: human.id }), { code: 'unknown-tag' }, 'found by its exact name');
    assert.throws(() => store.removeTag({ project: 'alpha', name: 'ui', actor: 999 }), { code: 'unknown-actor' });
    const gone = store.removeTag({ project: 'alpha', name: 'ui', actor: human.id });
    assert.deepEqual([gone.tag.name, gone.tag.description, gone.tag.count, gone.tickets], ['ui', 'Screens.', 2, [one.id, two.id]]);
    assert.deepEqual(store.listTags('alpha').map((t) => t.name), ['tracker']);
    assert.deepEqual(store.getTicket(one.id).tags, ['tracker']);
    assert.deepEqual(store.getTicket(two.id).tags, []);
    assert.equal(store.getTicket(one.id).version, versions.get(one.id) + 1);
    assert.equal(store.getTicket(two.id).version, versions.get(two.id) + 1);
    assert.equal(store.getTicket(three.id).version, versions.get(three.id), 'a ticket without it is untouched');
    assert.deepEqual(store.getTicket(theirs.id).tags, ['ui'], "another project's tag is never touched");
    assert.deepEqual(store.listTags('beta').map((t) => t.name), ['ui']);
    const last = store.listEvents(two.id).filter((e) => e.field === 'tags').at(-1);
    assert.deepEqual([last.from, last.to], [JSON.stringify(['ui']), '[]']);
    assert.throws(() => store.removeTag({ project: 'alpha', name: 'ui', actor: human.id }), { code: 'unknown-tag' }, 'gone is gone');
    const savedOnly = store.addTag({ project: 'alpha', name: 'later', actor: human.id });
    assert.deepEqual(store.removeTag({ project: 'alpha', name: 'later', actor: human.id }), { tag: savedOnly, tickets: [] }, 'a saved tag no ticket carries');
    assert.deepEqual(store.listTags('alpha').map((t) => t.name), ['tracker']);
  } finally { cleanup(); }
});

// ── A ticket's topics (SP-247) ──────────────────────────────────────────────

test("a ticket's topics change through changeTicket: one ticket carries two topics, one topic sits on two tickets, each change steps the version and writes one event", () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const login = store.addTopic({ project: 'alpha', name: 'login', actor: human.id });
    const billing = store.addTopic({ project: 'alpha', name: 'Billing', actor: human.id });
    const one = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'One', status: 'queued' });
    const two = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Two', status: 'queued' });
    assert.deepEqual(store.ticketTopicsOf('alpha'), new Map(), 'none yet');

    const r = store.changeTicket(one.id, { actor: human.id, topics: [login.id, billing.id, login.id], ifVersion: one.version });
    assert.equal(r.ok, true);
    assert.deepEqual(r.changed, ['topics']);
    assert.equal(r.ticket.version, one.version + 1);
    store.changeTicket(two.id, { actor: human.id, topics: [login.id] });
    assert.deepEqual(store.ticketTopicsOf('alpha'), new Map([
      [one.id, [{ id: billing.id, name: 'Billing' }, { id: login.id, name: 'login' }]],
      [two.id, [{ id: login.id, name: 'login' }]],
    ]), 'alphabetical, case aside');
    const event = store.listEvents(one.id).find((e) => e.field === 'topics');
    assert.deepEqual([event.actor, event.from, event.to], [human.id, '[]', JSON.stringify([login.id, billing.id].sort((a, b) => a - b))]);

    const same = store.changeTicket(one.id, { actor: human.id, topics: [billing.id, login.id] });
    assert.deepEqual([same.changed, same.ticket.version], [[], one.version + 1], 'the same topics again are not a change');

    store.changeTicket(one.id, { actor: human.id, topics: [billing.id] });
    assert.deepEqual(store.ticketTopicsOf('alpha').get(one.id), [{ id: billing.id, name: 'Billing' }], 'removed');
    store.changeTicket(one.id, { actor: human.id, topics: [], priority: 'high' });
    assert.equal(store.ticketTopicsOf('alpha').has(one.id), false);
    assert.equal(store.getTicket(one.id).priority, 'high', 'other fields change in the same write');
    assert.equal(store.getTicket(one.id).version, one.version + 3, 'one step per write');
  } finally { cleanup(); }
});

test("a topic of another project, an unknown topic or a bad list is refused and changes nothing; a moved ticket is refused at its version guard", () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const theirs = store.addTopic({ project: 'beta', name: 'Theirs', actor: human.id });
    const ours = store.addTopic({ project: 'alpha', name: 'Ours', actor: human.id });
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'One', status: 'queued' });
    assert.throws(() => store.changeTicket(t.id, { actor: human.id, topics: [ours.id, theirs.id], priority: 'high' }), { code: 'bad-topic' });
    assert.throws(() => store.changeTicket(t.id, { actor: human.id, topics: [9999] }), { code: 'bad-topic' });
    for (const topics of ['Ours', [String(ours.id)], [0], [1.5], null]) {
      assert.throws(() => store.changeTicket(t.id, { actor: human.id, topics }), { code: 'bad-topics' }, JSON.stringify(topics));
    }
    const after = store.getTicket(t.id);
    assert.deepEqual([after.version, after.priority], [t.version, null], 'nothing changed');
    assert.equal(store.ticketTopicsOf('alpha').size, 0);
    const moved = store.changeTicket(t.id, { actor: human.id, topics: [ours.id], ifVersion: t.version + 5 });
    assert.deepEqual([moved.ok, moved.refused], [false, 'moved']);
    assert.equal(store.ticketTopicsOf('alpha').size, 0);
  } finally { cleanup(); }
});

test("a deleted ticket takes its topic links with it, and the topic stays", () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const login = store.addTopic({ project: 'alpha', name: 'Login', actor: human.id });
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'One', status: 'queued' });
    store.changeTicket(t.id, { actor: human.id, topics: [login.id] });
    store.deleteTicket(t.id, { actor: human.id });
    assert.equal(store.ticketTopicsOf('alpha').size, 0);
    assert.deepEqual(store.listTopics('alpha').map((x) => x.name), ['Login']);
  } finally { cleanup(); }
});

test('a ticket\'s class: type, who started it and how it ended, at filing and by a change, each an event (SP-345)', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Fix-up', status: 'queued', type: 'Operational', startedBy: 'agent' });
    assert.equal(t.type, 'operational');
    assert.equal(t.startedBy, 'agent');
    assert.equal(t.outcome, null);
    const bare = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Old', status: 'queued' });
    assert.deepEqual([bare.type, bare.startedBy, bare.outcome], [null, null, null]);

    const out = store.changeTicket(t.id, { actor: human.id, type: 'fix', startedBy: 'operator' });
    assert.equal(out.ok, true);
    assert.deepEqual(out.changed.sort(), ['startedBy', 'type']);
    assert.equal(store.getTicket(t.id).type, 'fix');
    assert.deepEqual(store.listEvents(t.id).filter((e) => e.field === 'type').map((e) => [e.from, e.to]), [['operational', 'fix']]);
    // "none" clears one.
    assert.equal(store.changeTicket(t.id, { actor: human.id, startedBy: 'none' }).ticket.startedBy, null);
  } finally { cleanup(); }
});

test('a database made while the field was called kind opens with every value under type, history too (SP-426)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'kind.db');
  try {
    // Make today's shape, then turn it back into the shape before SP-426.
    const first = openStore(path);
    const dane = first.createActor({ kind: 'human', name: 'Dane' });
    first.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id });
    const t = first.fileTicket({ project: 'alpha', actor: dane.id, name: 'Old one', status: 'queued', type: 'operational', startedBy: 'agent' });
    first.changeTicket(t.id, { actor: dane.id, type: 'fix' });
    const blank = first.fileTicket({ project: 'alpha', actor: dane.id, name: 'Never classed', status: 'queued' });
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE tickets RENAME COLUMN type TO kind; UPDATE events SET field = 'kind' WHERE field = 'type'");
    raw.close();

    openStore(path).close(); // a second opening must change nothing twice
    const store = openStore(path);
    try {
      assert.equal(store.getTicket(t.id).type, 'fix');
      assert.equal(store.getTicket(t.id).startedBy, 'agent');
      assert.equal(store.getTicket(blank.id).type, null);
      assert.deepEqual(store.listEvents(t.id).filter((e) => e.field === 'type').map((e) => [e.from, e.to]), [['operational', 'fix']]);
      assert.equal(store.listEvents(t.id).filter((e) => e.field === 'kind').length, 0);
    } finally { store.close(); }
    const after = new DatabaseSync(path);
    try {
      const columns = after.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
      assert.ok(columns.includes('type') && !columns.includes('kind'), columns.join(', '));
    } finally { after.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a ticket\'s class: a value that is none of the choices is refused, nothing saved', () => {
  const { store, machine, cleanup } = fixture();
  try {
    assert.throws(() => store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued', type: 'bug' }), { code: 'unknown-type' });
    assert.equal(store.listTickets('alpha').length, 0);
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    assert.throws(() => store.changeTicket(t.id, { actor: machine.id, startedBy: 'robot' }), { code: 'unknown-started-by' });
    assert.equal(store.getTicket(t.id).version, 1);
  } finally { cleanup(); }
});

test('only a closed ticket has an ending; reopening one clears it in the same write', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    assert.throws(() => store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued', outcome: 'done' }), { code: 'outcome-on-open' });
    const t = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'x', status: 'queued' });
    assert.throws(() => store.changeTicket(t.id, { actor: human.id, outcome: 'wont-do' }), { code: 'outcome-on-open' });
    assert.equal(store.getTicket(t.id).version, 1);
    // Closing and ending in one write is allowed.
    const closed = store.changeTicket(t.id, { actor: human.id, status: 'live', outcome: "Won't do" });
    assert.equal(closed.ticket.outcome, 'wont-do');
    // Back out of Live: the ending goes with it, recorded as an event.
    const reopened = store.changeTicket(t.id, { actor: human.id, status: 'queued' });
    assert.equal(reopened.ticket.outcome, null);
    assert.deepEqual(reopened.changed.sort(), ['outcome', 'status']);
    assert.deepEqual(store.listEvents(t.id).filter((e) => e.field === 'outcome').map((e) => [e.from, e.to]), [[null, 'wont-do'], ['wont-do', null]]);
    // Filed closed with an ending (an import or a test ticket).
    assert.equal(store.fileTicket({ project: 'alpha', actor: machine.id, name: 'y', status: 'live', outcome: 'test' }).outcome, 'test');
  } finally { cleanup(); }
});

test('a database made before tickets had a class gains the three columns, empty, nothing else touched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-store-'));
  const path = join(dir, 'old.db');
  try {
    const first = openStore(path);
    const human = first.createActor({ kind: 'human', name: 'Operator' });
    first.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
    first.fileTicket({ project: 'alpha', actor: human.id, name: 'One', status: 'queued', priority: 'high' });
    first.close();
    const old = new DatabaseSync(path);
    for (const c of ['type', 'started_by', 'outcome']) old.exec(`ALTER TABLE tickets DROP COLUMN ${c}`);
    old.close();
    const store = openStore(path);
    try {
      const t = store.getTicket('AL-1');
      assert.deepEqual([t.name, t.priority, t.type, t.startedBy, t.outcome], ['One', 'high', null, null, null]);
      assert.equal(store.changeTicket('AL-1', { actor: human.id, type: 'feature' }).ticket.type, 'feature');
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── API usage rows (SP-398) ─────────────────────────────────────────────────

test('an API usage row is recorded with its action, model, ticket and four token counts, listed newest first with its total, and never shows on another project', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.listUsage('alpha'), [], 'none yet');
    const a = store.addUsage({ project: 'alpha', at: '2026-11-19T10:00:00-07:00', action: ' /loop-build ', model: 'claude-opus-5-5', ticket: 'AL-3',
      input: 10, output: 200, cacheWrite: 3000, cacheRead: 40000, session: 'abc', actor: machine.id });
    assert.deepEqual(a, {
      id: a.id, project: 'alpha', at: '2026-11-19T17:00:00.000Z', action: '/loop-build', model: 'claude-opus-5-5', ticket: 'AL-3',
      input: 10, output: 200, cacheWrite: 3000, cacheRead: 40000, total: 43210, session: 'abc', account: null,
      createdBy: machine.id, createdByName: 'Loop', createdAt: a.createdAt,
    });
    const b = store.addUsage({ project: 'alpha', at: '2026-11-19T18:00:00Z', action: 'Hand-run session', model: 'claude-sonnet-5-5', actor: human.id });
    assert.deepEqual([b.ticket, b.input, b.output, b.cacheWrite, b.cacheRead, b.total, b.session], [null, 0, 0, 0, 0, 0, null], 'ticket, counts and session may be left out');
    store.addUsage({ project: 'beta', at: '2026-11-19T18:00:00Z', action: 'Theirs', model: 'm', actor: human.id });
    assert.deepEqual(store.listUsage('alpha').map((u) => u.action), ['Hand-run session', '/loop-build'], 'newest first');
    assert.deepEqual(store.listUsage('alpha')[1], a);
    assert.deepEqual(store.listUsage('beta').map((u) => u.action), ['Theirs']);
  } finally { cleanup(); }
});

test('one session records one row per model, so a pass recorded twice is counted once; another model of it, or the same session on another project, still goes in', () => {
  const { store, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const row = { project: 'alpha', at: '2026-11-19T18:00:00Z', action: '/loop-review', model: 'claude-opus-5-5', session: 's1', input: 5, actor: machine.id };
    store.addUsage(row);
    assert.throws(() => store.addUsage(row), { code: 'usage-exists' });
    store.addUsage({ ...row, model: 'claude-haiku-5-5' });
    store.addUsage({ ...row, project: 'beta' });
    assert.equal(store.listUsage('alpha').length, 2);
  } finally { cleanup(); }
});

test('an API usage row with no action or model, no readable time, a bad count, on an unknown project or by an unknown actor is refused and nothing is kept', () => {
  const { store, human, cleanup } = fixture();
  try {
    const add = (over) => () => store.addUsage({ project: 'alpha', at: '2026-11-19T18:00:00Z', action: 'x', model: 'm', actor: human.id, ...over });
    for (const over of [{ action: '' }, { action: '  ' }, { model: undefined }, { model: 42 }, { at: 'soon' }, { at: undefined },
      { input: -1 }, { output: 1.5 }, { cacheRead: '12' }, { action: 'x'.repeat(201) }, { ticket: 7 }]) {
      assert.throws(add(over), { code: 'bad-usage' }, JSON.stringify(over));
    }
    assert.throws(add({ project: 'nope' }), { code: 'unknown-project' });
    assert.throws(add({ actor: 999 }), { code: 'unknown-actor' });
    assert.deepEqual(store.listUsage('alpha'), []);
  } finally { cleanup(); }
});

test("an API usage row's fields change one by one and read back; one of another project, or none, is refused and nothing changes; a removed row is gone", () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const a = store.addUsage({ project: 'alpha', at: '2026-11-19T18:00:00Z', action: '/loop-build', model: 'claude-opus-5-5', ticket: 'AL-1', input: 1, output: 2, actor: human.id });
    const changed = store.changeUsage({ project: 'alpha', id: a.id, ticket: 'AL-2', output: 20, actor: human.id });
    assert.deepEqual([changed.action, changed.model, changed.ticket, changed.input, changed.output, changed.total], ['/loop-build', 'claude-opus-5-5', 'AL-2', 1, 20, 21], 'what was left out is kept');
    assert.equal(store.changeUsage({ project: 'alpha', id: a.id, ticket: null, actor: human.id }).ticket, null, 'the ticket can be cleared');
    assert.throws(() => store.changeUsage({ project: 'alpha', id: a.id, model: '', actor: human.id }), { code: 'bad-usage' });
    assert.throws(() => store.changeUsage({ project: 'beta', id: a.id, output: 1, actor: human.id }), { code: 'unknown-usage' });
    assert.throws(() => store.changeUsage({ project: 'alpha', id: 999, output: 1, actor: human.id }), { code: 'unknown-usage' });
    assert.equal(store.listUsage('alpha')[0].output, 20);
    assert.throws(() => store.removeUsage({ project: 'beta', id: a.id, actor: human.id }), { code: 'unknown-usage' });
    assert.equal(store.removeUsage({ project: 'alpha', id: a.id, actor: human.id }).id, a.id);
    assert.deepEqual(store.listUsage('alpha'), []);
  } finally { cleanup(); }
});

test('a deleted project takes its API usage rows with it', () => {
  const { store, human, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    store.addUsage({ project: 'beta', at: '2026-11-19T18:00:00Z', action: 'x', model: 'm', actor: human.id });
    store.deleteProject('beta');
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.listUsage('beta'), []);
  } finally { cleanup(); }
});

test('SP-602: a database from before usage rows named an account gains the column, and old rows read back with none', () => {
  const f = fixture();
  try {
    f.store.addUsage({ project: 'alpha', actor: f.machine.id, at: '2026-12-01T10:00:00Z', action: '/loop-build', model: 'm', input: 1, session: 's1' });
    f.store.close();
    const raw = new DatabaseSync(f.path);
    raw.exec('ALTER TABLE api_usage DROP COLUMN account');
    raw.close();
    const again = openStore(f.path);
    try {
      assert.equal(again.listUsage('alpha')[0].account, null);
      const made = again.addUsage({ project: 'alpha', actor: f.machine.id, at: '2026-12-01T11:00:00Z', action: '/loop-build', model: 'm', session: 's2', account: 'acct_one' });
      assert.equal(made.account, 'acct_one');
      assert.throws(() => again.addUsage({ project: 'alpha', actor: f.machine.id, at: '2026-12-01T11:00:00Z', action: 'x', model: 'm', account: 'bad name' }), { code: 'bad-usage' });
    } finally { again.close(); }
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('titleExamples pairs his newest title with the one before his first rename in his latest run (SP-827)', () => {
  const f = fixture();
  try {
    const { store, human, machine } = f;
    const mk = (name) => store.fileTicket({ project: 'alpha', actor: machine.id, name, status: 'queued' });
    const rename = (t, actor, name) => store.changeTicket(t.id, { actor, name });
    // Two renames in a row: the loop's title, then his newest.
    const two = mk('Loop wording');
    rename(two, human.id, 'First try wording');
    rename(two, human.id, 'Say it plainly now');
    // A to B and back to A teaches nothing.
    const back = mk('Same again');
    rename(back, human.id, 'Other words');
    rename(back, human.id, 'Same again');
    // A loop's rename in between ends the run: only his latest run counts.
    const between = mk('Old one');
    rename(between, human.id, 'His early try');
    rename(between, machine.id, 'Loop took over');
    rename(between, human.id, 'His later title');
    assert.deepEqual(store.titleExamples().map((e) => [e.ticket, e.from, e.to]), [
      [between.id, 'Loop took over', 'His later title'],
      [two.id, 'Loop wording', 'Say it plainly now'],
    ]);
  } finally { f.cleanup(); }
});

test('day annotations: saved and read back with author and time, scoped by project, refused when empty or too long, deleted by id', () => {
  const { store, human, machine, cleanup } = fixture();
  try {
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    assert.deepEqual(store.listDayAnnotations(), [], 'a fresh database has the table and no rows');
    const a = store.addDayAnnotation({ project: 'alpha', date: '2026-12-14', body: '  two people away  ', author: human.id });
    assert.equal(a.body, 'two people away', 'trimmed');
    assert.equal(a.authorName, 'Operator');
    assert.equal(a.project, 'alpha');
    store.addDayAnnotation({ project: null, date: '2026-12-14', body: 'holiday', author: human.id });
    store.addDayAnnotation({ project: 'beta', date: '2026-12-15', body: 'beta day', author: human.id });
    const bodies = (opts) => store.listDayAnnotations(opts).map((n) => n.body);
    assert.deepEqual(bodies({ project: 'alpha' }), ['two people away', 'holiday']);
    assert.deepEqual(bodies({ only: new Set(['alpha']) }), ['two people away'], 'a limited reader never gets an all-projects one');
    assert.deepEqual(bodies({ from: '2026-12-15' }), ['beta day']);
    assert.throws(() => store.addDayAnnotation({ project: 'alpha', date: '2026-12-14', body: ' ', author: human.id }), { code: 'empty-annotation' });
    assert.throws(() => store.addDayAnnotation({ project: 'alpha', date: '2026-12-14', body: 'x'.repeat(2001), author: human.id }), { code: 'annotation-too-long' });
    assert.throws(() => store.addDayAnnotation({ project: 'alpha', date: '2026-13-40', body: 'x', author: human.id }), { code: 'bad-date' });
    assert.throws(() => store.addDayAnnotation({ project: 'alpha', date: '2026-02-30', body: 'x', author: human.id }), { code: 'bad-date' }, 'a day that does not exist is refused');
    assert.throws(() => store.addDayAnnotation({ project: 'nope', date: '2026-12-14', body: 'x', author: human.id }), { code: 'unknown-project' });
    assert.equal(store.listDayAnnotations().length, 3, 'a refused save stores nothing');
    assert.equal(store.canAnnotate(machine.id, 'alpha'), false, 'a loop never writes one');
    assert.equal(store.canAnnotate(human.id, null), true);
    assert.equal(store.deleteDayAnnotation(a.id), true);
    assert.equal(store.deleteDayAnnotation(a.id), false);
    assert.equal(store.listDayAnnotations().length, 2);
  } finally { cleanup(); }
});
