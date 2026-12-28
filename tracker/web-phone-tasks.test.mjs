/**
 * Tests for the phone fit of the Tasks pages (SP-838): Lanes scroll inside
 * their own box with the project name in view, the List keeps ticket number
 * and name in view, the filters stack two to a row, and every rule is held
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

test('Lanes keep readable stage widths and scroll inside their own box', () => {
  has(/main \.lanes \{ overflow-x: auto; max-width: 100%/);
  has(/main \.lanes \.lanes-head, main \.lanes \.lane \{[^}]*grid-template-columns: 7rem repeat\(7, 8rem\)/);
  has(/main \.lanes \.lane-corner, main \.lanes \.lane-name \{ position: sticky; left: 0; z-index: 4/);
});

test('the List keeps the ticket number and name in view while the rest scrolls', () => {
  has(/main \.group :is\(td, th\)\.id, main \.group :is\(td, th\)\.name \{ position: sticky/);
  has(/main \.group :is\(td, th\)\.id \{ left: 0; \}/);
  has(/main \.group :is\(td, th\)\.name \{ left: 4\.75rem/);
  has(/main \.group td\.name a \{[^}]*min-height: var\(--tap-target\)/);
});

test('the filters fill the width two to a row and the search sits on its own row', () => {
  has(/main \.tasks-bar \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  has(/main \.tasks-bar \.class-filters \{ display: contents/);
  has(/main \.tasks-bar form\.search[^{]*\{ grid-column: 1 \/ -1/);
  has(/body main \.tasks-bar :is\(select, input\) \{ width: 100% !important/);
});

test('the Add Task form fills the width, the Project dropdown under its label', () => {
  has(/section\.add-task :is\(select, textarea, input\[type="text"\]\) \{ width: 100%/);
  has(/section\.add-task \.pane-project\.fields \{ grid-template-columns: minmax\(0, 1fr\); flex: 1 1 100%/);
  has(/\.pane-project\.fields > \.beside > \* \{ grid-column: 1; justify-self: stretch/);
});

test('the List pins two border-box columns, the name offset equal to the number width, headings above app.css', () => {
  has(/:is\(th, td\)\.id[^{]*\{ box-sizing: border-box/);
  has(/th\.id, body main \.group td\.id \{ width: 4\.75rem; min-width: 4\.75rem; max-width: 4\.75rem/);
  has(/:is\(td, th\)\.name \{ left: 4\.75rem/);
  has(/:last-child \{ width: auto/);
  has(/body main \.group table thead tr:not\(\.table-filter-row\) :is\(th\.id, th\.name\) \{ z-index: 3/);
});

test('this ticket adds no raw colours and no rule outside the phone query', () => {
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,6}\b|rgba?\(/);
  assert.equal((rules.match(/@media/g) ?? []).length, 1);
  assert.doesNotMatch(readFileSync(WEB('app.css'), 'utf8'), /SP-838/);
});
