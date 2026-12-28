/**
 * Tests for the phone fit of Task Details and Waiting on You (SP-837): one
 * column, nothing wider than the screen, each waiting ticket a small card,
 * and every rule held inside the phone query so a wide screen is unchanged.
 * One file per page (SP-352).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WEB } from './webTestKit.mjs';

const PHONE = readFileSync(WEB('phone.css'), 'utf8');
const rules = PHONE.replace(/\/\*[^]*?\*\//g, '');
const has = (re) => assert.match(rules, re);

test('Task Details is one column on a phone, whichever top section it draws', () => {
  has(/main \.quick, main \.quick\.loop-has, main \.quick\.his-move \{ grid-template-columns: minmax\(0, 1fr\)/);
  has(/main \.quick > \*, main \.quick \.act \{ min-width: 0; max-width: 100%/);
});

test('long links, code blocks and pictures stay inside the page', () => {
  has(/main \.banner, main \.quick, main \.description[^{]*\{ overflow-wrap: anywhere/);
  has(/main \.description pre[^{]*\{ max-width: 100%/);
  has(/main \.description img, main \.quick img \{ max-width: 100%; height: auto/);
});

test('a dialog fits the screen and its close button is a finger tall', () => {
  has(/dialog \{ max-width: calc\(100vw - var\(--space-6\)\); min-width: 0/);
  has(/dialog button\.close \{ min-width: var\(--tap-target\); min-height: var\(--tap-target\)/);
});

test('each Waiting on You ticket is a card, and its filters stack at full width', () => {
  has(/main table\.tickets thead \{ display: none/);
  has(/main table\.tickets tr \{ display: grid/);
  has(/main table\.tickets td\.when \{[^}]*white-space: normal/);
  has(/main \.waiting-filters \{ flex-direction: column/);
  has(/main \.waiting-filters :is\(select, input\) \{ width: 100% !important/);
  // The pickers hold their label and dropdown in a column, or the dropdown shrinks beside its label (measured 112 pixels).
  has(/main \.waiting-filters :is\([^)]*\.project-picker[^)]*\) \{ flex-direction: column/);
  // The older auto-width rule must not name the waiting filters: :is() takes its heaviest entry's weight and would outrank the full-width rule.
  assert.doesNotMatch(rules, /:is\([^)]*\.waiting-filters[^)]*\) select \{ width: auto/);
  has(/main table\.tickets td \{[^}]*white-space: normal/);
});

test('a wide table in a description scrolls in its own box and keeps its words whole', () => {
  has(/main \.description :is\(th, td\) \{ overflow-wrap: break-word/);
});

test('this ticket adds no raw colours and no rule outside the phone query', () => {
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,6}\b|rgba?\(/);
  assert.equal((rules.match(/@media/g) ?? []).length, 1);
  assert.doesNotMatch(readFileSync(WEB('app.css'), 'utf8'), /SP-837/);
});
