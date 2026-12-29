/**
 * Tests for the phone fit of the management pages (SP-839): Projects, a
 * project's Overview, Topics, Users and Settings. The Name stays in view in
 * each table, a table's visually hidden words are clipped with its box (they
 * once widened the Users page), Key Metrics stack, and every rule is held
 * inside the one phone query so a wide screen is unchanged. One file per
 * page (SP-352).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WEB } from './webTestKit.mjs';

const PHONE = readFileSync(WEB('phone.css'), 'utf8');
const rules = PHONE.replace(/\/\*[^]*?\*\//g, '');
const has = (re) => assert.match(rules, re);

test('a table box is the containing block for its hidden words, so they never widen the page', () => {
  has(/main \.table-wrap \{ position: relative; \}/);
});

test('the Name stays in view in the Projects, Topics, Tags, Users and members tables', () => {
  has(/main \.table-wrap > table\.projects:not\(\.doc-list, \.task-files, \.spirality-docs, \.ai-accounts\) :is\(th, td\)\.name \{ position: sticky; left: 0; z-index: 1; background: var\(--bg-surface\)/);
  has(/thead tr:not\(\.table-filter-row\) th\.name \{ z-index: 3; background: var\(--table-head-bg\)/);
  has(/table\.projects:not\([^)]*\) td\.name a \{[^}]*min-height: var\(--tap-target\)/);
});

test('the pinned Name never reaches the Docs and AI Account tables, whose long names would cover their buttons', () => {
  assert.doesNotMatch(rules, /table\.projects (:is|thead|td\.name)/);
});

test('the row icon links and the Settings tabs are as tall as a tap target', () => {
  has(/td\.actions a\.action \{[^}]*min-height: var\(--tap-target\)/);
  has(/nav\.settings-tabs a \{[^}]*min-height: var\(--tap-target\)/);
});

test('the row buttons keep one line so they stay tappable inside the scrolling box', () => {
  has(/:is\(th, td\)\.actions \{ white-space: nowrap; \}/);
});

test('the small buttons and links are a finger tall, and the Database Setup file name stays in view', () => {
  has(/--btn-height-sm: var\(--tap-target\)/);
  has(/table\.projects > :is\(thead, tbody\) > tr > :is\(th, td\)\.label \{ position: sticky; left: 0;[^}]*max-width: 8rem/);
  has(/details\.sql-handoffs \.table-wrap > table\.projects > tbody > tr > td\.actions \{ white-space: normal; width: 9rem; min-width: 9rem; max-width: 9rem; \}/);
  has(/details\.colex > summary \{ min-height: var\(--tap-target\)/);
});

test('a long pinned name is capped and breaks, so it never covers the row buttons', () => {
  has(/table\.projects:not\([^)]*\) :is\(th, td\)\.name \{ position: sticky;[^}]*max-width: 8rem[^}]*overflow-wrap: anywhere/);
});

test('both Database Setup tables draw File as a pinned label heading', () => {
  const src = readFileSync(new URL('./web/render-settings.mjs', import.meta.url), 'utf8');
  assert.equal((src.match(/<th class="label">File<\/th>/g) || []).length, 2);
});

test('Key Metrics and the other label-and-value lists stack, each label over its value', () => {
  has(/main dl\.details \{ grid-template-columns: minmax\(0, 1fr\); gap: 0; \}/);
  has(/main dl\.details dd \{ min-width: 0; overflow-wrap: anywhere; \}/);
});

test('this ticket adds no raw colours and no rule outside the phone query', () => {
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,6}\b|rgba?\(/);
  assert.equal((rules.match(/@media/g) ?? []).length, 1);
  assert.doesNotMatch(readFileSync(WEB('app.css'), 'utf8'), /SP-839/);
});
