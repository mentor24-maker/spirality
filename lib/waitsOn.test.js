'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  readWaitsOn, waitsOn, waitsOnText, holdReasons, handRunOnly, loopNodes, findWaitsOnLoops, loopReleases, loopLine, loopClosedBy,
} = require('./waitsOn.js');

test('a Waits on: line names the ticket it waits on', () => {
  assert.deepEqual(waitsOn('## Goal\nBuild it.\n\nWaits on: 86bctbf46\n'), ['86bctbf46']);
});

test('a tracker id waits as itself, any case (SP-32)', () => {
  assert.deepEqual(waitsOn('Waits on: SP-12'), ['sp-12']);
  assert.deepEqual(waitsOn('- **Waits on:** SP-12, sp-3'), ['sp-12', 'sp-3']);
});

test('several ids and links on one line, any letter case, no repeats', () => {
  const body = 'WAITS ON: https://app.clickup.com/t/86bctbf46, 86BCTBW76, https://app.clickup.com/t/90141423066/86bctbw76';
  assert.deepEqual(waitsOn(body), ['86bctbf46', '86bctbw76']);
});

test('several Waits on: lines add up', () => {
  assert.deepEqual(waitsOn('Waits on: aaa1\ntext\n  Waits on: bbb2'), ['aaa1', 'bbb2']);
});

test('a tracker-style id is accepted', () => {
  assert.deepEqual(waitsOn('Waits on: SP-12'), ['sp-12']);
});

test('formatting around an id is ignored', () => {
  assert.deepEqual(waitsOn('Waits on: `86bctbf46`.'), ['86bctbf46']);
});

test('prose that mentions waiting is not a declaration', () => {
  assert.deepEqual(waitsOn('This waits on: nothing in particular, it just reads that way.'), []);
  assert.deepEqual(waitsOn('It waits on the API ticket.'), []);
  assert.deepEqual(waitsOn(''), []);
  assert.deepEqual(waitsOn(undefined), []);
});

test('a list marker, bold, italic or quote around the marker still counts (the markdown keeps them)', () => {
  for (const line of ['*   Waits on: aaa1', '- Waits on: aaa1', '+ Waits on: aaa1', '1. Waits on: aaa1',
    '**Waits on:** aaa1', '*Waits on:* aaa1', '> Waits on: aaa1', '> - **Waits on:** `aaa1`', '**Waits on: aaa1**']) {
    assert.deepEqual(readWaitsOn(`## Scope\n${line}\n`), { ids: ['aaa1'], unparsed: [] }, line);
  }
});

test('a link in angle brackets or a markdown link is read', () => {
  assert.deepEqual(waitsOn('Waits on: <https://app.clickup.com/t/aaa1>, [x](https://app.clickup.com/t/9/bbb2)'), ['aaa1', 'bbb2']);
});

test('a Waits on: line naming something that is not an id is reported, never dropped', () => {
  assert.deepEqual(readWaitsOn('Waits on: the API ticket').unparsed, ['the API ticket']);
  assert.deepEqual(readWaitsOn('Waits on: aaa1 (the API ticket)').unparsed, ['aaa1 (the API ticket)']);
  assert.deepEqual(readWaitsOn('Waits on: aaa1 and bbb2').unparsed, ['aaa1 and bbb2']);
  assert.deepEqual(readWaitsOn('Waits on: aaa1; bbb2').unparsed, ['aaa1; bbb2']);
  assert.deepEqual(readWaitsOn('Waits on: aaa1 and https://app.clickup.com/t/bbb2').unparsed, ['aaa1 and https://app.clickup.com/t/bbb2']);
  assert.deepEqual(readWaitsOn('- **Waits on:**').unparsed, ['(nothing named)']);
  assert.deepEqual(readWaitsOn('Waits on: aaa1, the API one'), { ids: ['aaa1'], unparsed: ['the API one'] });
});

test('queue and claim read the same text: markdown first, plain as the fallback', () => {
  assert.equal(waitsOnText({ markdown_description: '- Waits on: aaa1', description: 'Waits on: aaa1' }), '- Waits on: aaa1');
  assert.equal(waitsOnText({ description: 'Waits on: aaa1' }), 'Waits on: aaa1');
  assert.equal(waitsOnText({}), '');
});

test('only prerequisites still open hold a ticket back', () => {
  const t = { markdown_description: '* Waits on: aaa1, bbb2' };
  const states = { aaa1: 'closed', bbb2: 'open' };
  assert.deepEqual(holdReasons(t, (id) => states[id]), { reasons: ['waits on bbb2 (still open)'], unreadable: false });
  assert.deepEqual(holdReasons(t, () => 'closed'), { reasons: [], unreadable: false });
  assert.deepEqual(holdReasons({ description: 'no declaration' }, () => 'open'), { reasons: [], unreadable: false });
});

test('a prerequisite that cannot be read holds the ticket back and says so', () => {
  assert.deepEqual(holdReasons({ description: 'Waits on: typo1' }, () => 'unreadable'),
    { reasons: ['waits on typo1 (could not be read)'], unreadable: true });
  assert.deepEqual(holdReasons({ description: 'Waits on: aaa1' }, () => undefined).unreadable, true);
});

test('an unparsed Waits on: line holds the ticket back', () => {
  assert.deepEqual(holdReasons({ description: 'Waits on: aaa1 and bbb2' }, () => 'closed'),
    { reasons: ['its Waits on: line names "aaa1 and bbb2", which is not a ticket id or link'], unreadable: false });
});

test('an id followed by its title reads as the id (SP-313: the SP-276 shape)', () => {
  assert.deepEqual(readWaitsOn('Waits on: SP-265, SP-271 ("Run a project\'s lanes from Spirality\'s folder")'),
    { ids: ['sp-265', 'sp-271'], unparsed: [] });
  for (const line of ['Waits on: SP-271 "Run lanes"', 'Waits on: SP-271 (“Run lanes”)', "Waits on: SP-271 'Dane's lanes'",
    'Waits on: SP-271 ‘Dane’s lanes’', 'Waits on: SP-271 ( "Run lanes" )', '- **Waits on:** `SP-271` ("Run lanes").',
    'Waits on: https://app.clickup.com/t/86bctbf46 ("Run lanes")', 'Waits on: <https://app.clickup.com/t/86bctbf46> "Run lanes"',
    'Waits on: [x](https://app.clickup.com/t/86bctbf46) ("Run lanes")']) {
    const { ids, unparsed } = readWaitsOn(line);
    assert.equal(ids.length, 1, line);
    assert.deepEqual(unparsed, [], line);
  }
});

test('a comma inside a title does not split the piece', () => {
  assert.deepEqual(readWaitsOn('Waits on: SP-271 ("Run lanes, then checks"), SP-3'), { ids: ['sp-271', 'sp-3'], unparsed: [] });
  assert.deepEqual(readWaitsOn('Waits on: SP-265, SP-271 ("Run a project lanes, from Spirality")'), { ids: ['sp-265', 'sp-271'], unparsed: [] });
  assert.deepEqual(readWaitsOn('Waits on: SP-1 \'Dane\'s and Rich\'s, lanes\', SP-2'), { ids: ['sp-1', 'sp-2'], unparsed: [] });
});

test('text that is not an id then a quoted title is still refused (SP-313)', () => {
  assert.deepEqual(readWaitsOn('Waits on: the API ticket'), { ids: [], unparsed: ['the API ticket'] });
  assert.deepEqual(readWaitsOn('Waits on: aaa1 and bbb2'), { ids: [], unparsed: ['aaa1 and bbb2'] });
  for (const piece of ['SP-271 Run lanes', '("Run lanes")', '"Run lanes"', 'SP-271 (Run lanes)', 'SP-271 and SP-2 ("Run lanes")',
    'SP-271("Run lanes")', 'SP-271 "Run lanes" extra', 'SP-1 ("needs SP-2 first")', 'SP-1 "see https://app.clickup.com/t/bbb2"',
    "aaa1 'x' and bbb2 'y'", 'aaa1 "x" and bbb2 "y"', 'SP-1 ("unclosed',
    // A single quote not between two letters ends the title, so none of these hides bbb2 (review of PR #258).
    "SP-1 'x'; bbb2 'y'", "SP-1 'x'. and bbb2 'y'", "SP-1 ('x') and bbb2 ('y')", 'SP-1 ‘x’; bbb2 ‘y’',
    // A title with a bare ClickUp-style id, or any digit, might name a ticket.
    'SP-1 ("after 86bctbw76")', "SP-1 'after 86bctbw76'", 'SP-1 "step 2"']) {
    const got = readWaitsOn(`Waits on: ${piece}`);
    assert.deepEqual(got.ids, [], piece);
    assert.equal(got.unparsed.length, 1, piece);
  }
  assert.deepEqual(holdReasons({ description: 'Waits on: SP-271 Run lanes' }, () => 'closed').reasons,
    ['its Waits on: line names "SP-271 Run lanes", which is not a ticket id or link']);
});

test('an unclosed title keeps the rest of the line as one refused piece', () => {
  assert.deepEqual(readWaitsOn('Waits on: SP-1 ("oops, SP-2'), { ids: [], unparsed: ['SP-1 ("oops, SP-2'] });
});

// ── Waits on: loops (SP-476) ────────────────────────────────────────────────
// A ticket as the tracker lists it: id, created time (ms) and description.
const tk = (id, created, waits) => ({ id, date_created: String(created), markdown_description: waits ? `## Goal\nx\n\nWaits on: ${waits}\n` : 'no line' });
const lookupOpen = (open) => (id) => (open.map((x) => x.toLowerCase()).includes(id) ? 'open' : 'closed');
// What queue --claimable decides for each ticket: held reasons, given the open list.
const decide = (tickets) => {
  const releases = loopReleases(findWaitsOnLoops(loopNodes(tickets)));
  const open = tickets.map((t) => t.id);
  return Object.fromEntries(tickets.map((t) => [t.id, holdReasons(t, lookupOpen(open), { releasedFrom: releases.get(t.id.toLowerCase()) }).reasons]));
};

test('two tickets waiting on each other: the older goes first, the other stays held (SP-458 / SP-468)', () => {
  const tickets = [tk('SP-468', 2000, 'SP-458'), tk('SP-458', 1000, 'SP-468')];
  const loops = findWaitsOnLoops(loopNodes(tickets));
  assert.equal(loops.length, 1);
  assert.equal(loopLine(loops[0]), 'loop in Waits on: SP-458 -> SP-468 -> SP-458; SP-458 (oldest) goes first');
  assert.deepEqual(decide(tickets), { 'SP-468': ['waits on sp-458 (still open)'], 'SP-458': [] });
});

test('a three-ticket ring releases only the oldest', () => {
  const tickets = [tk('SP-2', 200, 'SP-3'), tk('SP-3', 300, 'SP-1'), tk('SP-1', 100, 'SP-2')];
  const loops = findWaitsOnLoops(loopNodes(tickets));
  assert.equal(loopLine(loops[0]), 'loop in Waits on: SP-1 -> SP-2 -> SP-3 -> SP-1; SP-1 (oldest) goes first');
  assert.deepEqual(decide(tickets), { 'SP-2': ['waits on sp-3 (still open)'], 'SP-3': ['waits on sp-1 (still open)'], 'SP-1': [] });
});

test('the oldest in a loop that also waits on an open ticket outside it stays held', () => {
  const tickets = [tk('SP-1', 100, 'SP-2, SP-9'), tk('SP-2', 200, 'SP-1'), tk('SP-9', 900)];
  assert.deepEqual(decide(tickets)['SP-1'], ['waits on sp-9 (still open)']);
  assert.deepEqual(decide(tickets)['SP-2'], ['waits on sp-1 (still open)']);
  // ...and one outside it that cannot be read holds it too.
  const loops = findWaitsOnLoops(loopNodes(tickets.slice(0, 2)));
  const held = holdReasons(tickets[0], (id) => (id === 'sp-9' ? 'unreadable' : 'open'), { releasedFrom: loopReleases(loops).get('sp-1') });
  assert.deepEqual(held, { reasons: ['waits on sp-9 (could not be read)'], unreadable: true });
});

test('a chain hanging off a loop is not a loop and is not released (SP-471 on SP-458)', () => {
  const tickets = [tk('SP-458', 1000, 'SP-468'), tk('SP-468', 2000, 'SP-458'), tk('SP-471', 500, 'SP-458'), tk('SP-461', 400, 'SP-471')];
  const loops = findWaitsOnLoops(loopNodes(tickets));
  assert.deepEqual(loops.map((l) => l.members.sort()), [['SP-458', 'SP-468']]);
  const d = decide(tickets);
  assert.deepEqual(d['SP-458'], []);
  assert.deepEqual(d['SP-471'], ['waits on sp-458 (still open)']);
  assert.deepEqual(d['SP-461'], ['waits on sp-471 (still open)']);
  // Once SP-458 closes (leaves the open list), SP-471 is claimable as today.
  const after = tickets.filter((t) => t.id !== 'SP-458');
  assert.deepEqual(decide(after)['SP-471'], []);
});

test('a ticket naming itself is a loop of one and goes first', () => {
  const tickets = [tk('SP-5', 100, 'SP-5')];
  const loops = findWaitsOnLoops(loopNodes(tickets));
  assert.equal(loopLine(loops[0]), 'loop in Waits on: SP-5 -> SP-5; SP-5 (oldest) goes first');
  assert.deepEqual(decide(tickets), { 'SP-5': [] });
});

test('no loop: nothing is released and nothing is printed', () => {
  const tickets = [tk('SP-1', 100, 'SP-2'), tk('SP-2', 200), tk('SP-3', 300, 'SP-1, SP-2')];
  assert.deepEqual(findWaitsOnLoops(loopNodes(tickets)), []);
  assert.deepEqual(decide(tickets), { 'SP-1': ['waits on sp-2 (still open)'], 'SP-2': [], 'SP-3': ['waits on sp-1 (still open)', 'waits on sp-2 (still open)'] });
});

test('a tie on created date goes to the lower id; a loop through a closed ticket is no loop', () => {
  const tied = findWaitsOnLoops(loopNodes([tk('SP-10', 100, 'SP-9'), tk('SP-9', 100, 'SP-10')]));
  assert.equal(tied[0].first, 'SP-9');
  // SP-2 is closed, so it is not among the open tickets: SP-1 just waits on a closed ticket.
  assert.deepEqual(findWaitsOnLoops(loopNodes([tk('SP-1', 100, 'SP-2')])), []);
});

test('a loop of loops is one loop with one ticket going first', () => {
  // SP-1 <-> SP-2 and SP-2 <-> SP-3: all three wait, through each other, on every other.
  const tickets = [tk('SP-1', 100, 'SP-2'), tk('SP-2', 200, 'SP-1, SP-3'), tk('SP-3', 300, 'SP-2')];
  const loops = findWaitsOnLoops(loopNodes(tickets));
  assert.equal(loops.length, 1);
  assert.equal(loops[0].first, 'SP-1');
  assert.deepEqual(decide(tickets), { 'SP-1': [], 'SP-2': ['waits on sp-1 (still open)', 'waits on sp-3 (still open)'], 'SP-3': ['waits on sp-2 (still open)'] });
});

test('a new Waits on: line that would close a loop is found, with the id to drop', () => {
  const nodes = loopNodes([tk('SP-458', 1000), tk('SP-468', 2000, 'SP-458')]);
  assert.deepEqual(loopClosedBy({ id: 'SP-458', waits: ['sp-468'], nodes }), { cycle: ['SP-458', 'SP-468', 'SP-458'], drop: 'SP-468' });
  const ring = loopNodes([tk('SP-1', 100), tk('SP-2', 200, 'SP-3'), tk('SP-3', 300, 'SP-1')]);
  assert.deepEqual(loopClosedBy({ id: 'sp-1', waits: ['sp-9', 'sp-2'], nodes: ring }), { cycle: ['SP-1', 'SP-2', 'SP-3', 'SP-1'], drop: 'SP-2' });
  assert.deepEqual(loopClosedBy({ id: 'SP-7', waits: ['sp-7'], nodes }), { cycle: ['SP-7', 'SP-7'], drop: 'SP-7' });
});

test('a new Waits on: line that closes no loop passes, and replaces the ticket\'s old line', () => {
  const nodes = loopNodes([tk('SP-458', 1000, 'SP-468'), tk('SP-468', 2000), tk('SP-471', 500, 'SP-458')]);
  // SP-468 waiting on SP-471 would close SP-468 -> SP-471 -> SP-458 -> SP-468.
  assert.deepEqual(loopClosedBy({ id: 'SP-468', waits: ['sp-471'], nodes }).cycle, ['SP-468', 'SP-471', 'SP-458', 'SP-468']);
  assert.equal(loopClosedBy({ id: 'SP-468', waits: [], nodes }), null);
  assert.equal(loopClosedBy({ id: 'SP-458', waits: ['sp-471'], nodes: loopNodes([tk('SP-471', 500)]) }), null);
  // The ticket's own old line is replaced, not added to: SP-458 dropping SP-468 leaves no loop.
  const looped = loopNodes([tk('SP-458', 1000, 'SP-468'), tk('SP-468', 2000, 'SP-458')]);
  assert.equal(loopClosedBy({ id: 'SP-458', waits: [], nodes: looped }), null);
  // A ticket not yet listed (a brand-new one) is added; nothing waits on it, so no loop.
  assert.equal(loopClosedBy({ id: 'SP-999', waits: ['sp-458'], nodes: looped }), null);
});

test('handRunOnly recognises the skill wording and the UB-36 wording, and nothing looser', () => {
  assert.equal(handRunOnly('Only a hand-run session may build this ticket: he chose to move it.'), true);
  assert.equal(handRunOnly('Intro\n\n**Hand-run session only** until SP-703 lands'), true);
  assert.equal(handRunOnly('- hand-run session only'), true);
  assert.equal(handRunOnly('A hand-run session might one day build this.'), false);
  assert.equal(handRunOnly(''), false);
  assert.equal(handRunOnly('- Hand-run session only tickets should show a badge'), false);
  assert.equal(handRunOnly('Hand-run session only tickets wait here'), false);
  assert.equal(handRunOnly('Hand-run session only, until SP-703 lands'), true);
  assert.equal(handRunOnly('Hand-run session only: see below'), true);
  assert.equal(handRunOnly('Hand-run session only (SP-703)'), true);
  assert.equal(handRunOnly('Hand-run session only.'), true);
});

test('holdReasons leaves the hand-run reason out when a hand-run session asks (handRun: false)', () => {
  const queued = { status: { status: 'queued' }, description: '**Hand-run session only**' };
  assert.deepEqual(holdReasons(queued, () => 'closed', { handRun: false }), { reasons: [], unreadable: false });
});

test('holdReasons holds a Queued hand-run ticket without a prerequisite, never a Rework one', () => {
  const queued = { status: { status: 'queued' }, description: '**Hand-run session only**' };
  assert.deepEqual(holdReasons(queued, () => 'closed'), { reasons: ['hand-run session only'], unreadable: false });
  const rework = { status: { status: 'rework' }, description: '**Hand-run session only**' };
  assert.deepEqual(holdReasons(rework, () => 'closed'), { reasons: [], unreadable: false });
  assert.deepEqual(holdReasons({ status: { status: 'queued' }, description: 'plain' }, () => 'closed').reasons, []);
});
