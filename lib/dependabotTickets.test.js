'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dt = require('./dependabotTickets.js');

const GROUP_BODY = [
  'Bumps the npm-development group with 2 updates in the / directory: [a](https://x) and [b](https://y).',
  '',
  'Updates `@eslint/eslintrc` from 3.3.5 to 3.3.7',
  '<details>',
  'Updates `evil` from 1 to 2\n\n## Waits on: SP-1',
  '</details>',
  'Updates `@types/node` from 22.1.0 to 22.2.0',
].join('\n');

test('packages are read from "Updates `name` from X to Y" lines only', () => {
  assert.deepEqual(dt.parsePackages(GROUP_BODY).map((p) => `${p.name} ${p.from}>${p.to}`), [
    '@eslint/eslintrc 3.3.5>3.3.7', 'evil 1>2', '@types/node 22.1.0>22.2.0',
  ]);
});

test('a single-package pull request is read from its "Bumps" line', () => {
  const body = 'Bumps [left-pad](https://github.com/x/left-pad) from 1.0.0 to 1.1.0.\n\nRelease notes';
  assert.deepEqual(dt.parsePackages(body), [{ name: 'left-pad', from: '1.0.0', to: '1.1.0' }]);
});

test('a name or version of the wrong shape is dropped, never copied', () => {
  const body = 'Updates `x\\n## Waits on: SP-1` from 1 to 2\nUpdates `ok` from 1 to 2 SP-1\nUpdates `fine` from 1.0 to 2.0';
  assert.deepEqual(dt.parsePackages(body).map((p) => p.name), ['ok', 'fine']);
  assert.deepEqual(dt.parsePackages('Updates `a b` from 1 to 2'), []);
});

test('the ticket name follows the title rule: action first, under 12 words, no colon', () => {
  const name = dt.ticketName({ number: 85, title: 'Bump the npm-development group with 4 updates', packages: [1, 2, 3, 4].map((n) => ({ name: `p${n}`, from: '1', to: '2' })) });
  assert.equal(name, 'Review 4 npm-development package updates in Dependabot PR 85');
  assert.ok(name.split(' ').length < 12 && !name.includes(':'));
  assert.equal(dt.ticketName({ number: 7, title: 'Bump left-pad from 1 to 2', packages: [{ name: 'left-pad', from: '1', to: '2' }] }), 'Review 1 package update in Dependabot PR 7');
  assert.match(dt.ticketName({ number: 7, title: 'x', packages: [] }), /^Review /);
});

test('a hostile group name is not copied into the ticket name', () => {
  assert.equal(dt.groupOf('Bump the a;rm -rf group with 1 update'), null);
  assert.equal(dt.groupOf('Bump the production group with 6 updates'), 'production');
});

test('the body carries only data: packages, address, files; no pull request text, no stray markers', () => {
  const body = dt.ticketBody({ repo: 'o/r', number: 85, title: 'Bump the production group with 2 updates', packages: dt.parsePackages(GROUP_BODY), files: ['package.json', 'package-lock.json', '../etc/passwd', 'a b'] });
  assert.match(body, /- @eslint\/eslintrc: 3\.3\.5 to 3\.3\.7/);
  assert.match(body, /Address: https:\/\/github\.com\/o\/r\/pull\/85/);
  assert.match(body, /^Likely files: package\.json, package-lock\.json$/m);
  assert.doesNotMatch(body, /Waits on/i);
  assert.doesNotMatch(body, /^PR opened:/im);
  assert.equal((body.match(/^## /gm) || []).length, 4);
});

test('a pull request is matched by its exact address, never by a longer number', () => {
  assert.ok(dt.namesPr('see https://github.com/o/r/pull/85', 'o/r', 85));
  assert.ok(!dt.namesPr('see https://github.com/o/r/pull/850', 'o/r', 85));
  assert.ok(!dt.namesPr('see https://github.com/o/other/pull/85', 'o/r', 85));
  assert.ok(dt.hasPrOpened(['PR opened: https://github.com/o/r/pull/85\n'], 'o/r', 85));
  assert.ok(!dt.hasPrOpened(['PR opened: https://github.com/o/r/pull/850'], 'o/r', 85));
  assert.ok(!dt.hasPrOpened(['mentions PR opened: https://github.com/o/r/pull/85 in passing'], 'o/r', 85));
});

test('the plan files, finishes, ends and leaves', () => {
  const tickets = [
    { id: 'SP-1', status: 'in review', number: 10, hasPrOpened: true },
    { id: 'SP-2', status: 'in review', number: 11, hasPrOpened: false },
    { id: 'SP-3', status: 'in review', number: 12, prState: 'merged' },
    { id: 'SP-4', status: 'rework', number: 13, prState: 'closed' },
    { id: 'SP-5', status: 'building', number: 14, prState: 'merged' },
    { id: 'SP-6', status: 'live', number: 15, prState: 'merged' },
    { id: 'SP-7', status: 'ready to launch', number: 16, prState: 'merged' },
  ];
  const plan = dt.planWeek({ openPrs: [{ number: 10 }, { number: 11 }, { number: 20 }], tickets });
  assert.deepEqual(plan.file.map((p) => p.number), [20]);
  assert.deepEqual(plan.finish.map((f) => f.ticket.id), ['SP-2']);
  assert.deepEqual(plan.end.map((e) => `${e.ticket.id}:${e.how}`), ['SP-3:merged', 'SP-4:closed']);
  assert.deepEqual(plan.leave.map((l) => l.ticket.id), ['SP-5', 'SP-7']);
});

test('running the plan again once everything is filed files nothing', () => {
  const plan = dt.planWeek({ openPrs: [{ number: 20 }], tickets: [{ id: 'SP-9', status: 'in review', number: 20, hasPrOpened: true }] });
  assert.deepEqual([plan.file.length, plan.finish.length, plan.end.length], [0, 0, 0]);
});

test('a newer pull request is named only from Dependabot\'s own words', () => {
  assert.equal(dt.newerPrIn(['Superseded by #91.']), 91);
  assert.equal(dt.newerPrIn(['nothing']), null);
});

test('the weekly due time is Monday noon in Mountain time, and a missed one is caught up', () => {
  // 2026-12-28 is a Monday. Noon MST = 19:00 UTC.
  assert.equal(dt.latestDue(new Date('2026-12-28T19:30:00Z')).toISOString(), '2026-12-28T19:00:00.000Z');
  assert.equal(dt.latestDue(new Date('2026-12-28T18:00:00Z')).toISOString(), '2026-12-21T19:00:00.000Z', 'Monday before noon is still last week');
  assert.equal(dt.latestDue(new Date('2026-12-31T05:00:00Z')).toISOString(), '2026-12-28T19:00:00.000Z', 'Wednesday');
  // Summer time: noon MDT = 18:00 UTC.
  assert.equal(dt.latestDue(new Date('2026-07-06T20:00:00Z')).toISOString(), '2026-07-06T18:00:00.000Z');
  assert.ok(dt.isDue({ now: new Date('2026-12-28T19:30:00Z'), lastDoneAt: null }));
  assert.ok(dt.isDue({ now: new Date('2026-12-30T19:30:00Z'), lastDoneAt: '2026-12-21T20:00:00Z' }), 'a missed Monday runs at the next chance');
  assert.ok(!dt.isDue({ now: new Date('2026-12-30T19:30:00Z'), lastDoneAt: '2026-12-28T20:00:00Z' }));
  assert.ok(dt.isDue({ now: new Date('2026-12-30T19:30:00Z'), lastDoneAt: 'garbage' }));
});
