/**
 * Tests for the phone fit of Reporting, API Usage and Docs (SP-840): the
 * filter bars wrap, the Docs search box shrinks to the screen, a wide table
 * scrolls inside its own box, and every rule stays inside the one phone
 * query. One file per page (SP-352).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WEB } from './webTestKit.mjs';

const PHONE = readFileSync(WEB('phone.css'), 'utf8');
const rules = PHONE.replace(/\/\*[^]*?\*\//g, '');
const has = (re) => assert.match(rules, re);

test('the Docs search box wraps under its label and may shrink below its wide-screen width', () => {
  has(/main \.doc-filters \{ flex-wrap: wrap; \}/);
  has(/main \.doc-filters #doc-search \{ min-width: 0; \}/);
});

test('the Reporting and API Usage filter bars keep their dropdowns at their own width and a finger tall', () => {
  has(/form\.report-scope, form\.usage-filter\) select[^}]*width: auto !important/);
  has(/main button, main select, main input[^{]*\{ min-height: var\(--tap-target\); font-size: 16px !important/);
});

test('a wide table scrolls inside its own box: Reporting outcomes and the Docs list sit in .table-wrap, which scrolls, and the phone rule leaves them to it', () => {
  const app = readFileSync(WEB('app.css'), 'utf8');
  assert.match(app, /\.table-wrap \{[^}]*overflow: auto;/, '.table-wrap scrolls in both directions');
  assert.match(readFileSync(WEB('page-reporting.mjs'), 'utf8'), /<div class="table-wrap"><table class="counts report outcomes">/);
  assert.match(readFileSync(WEB('render-docs.mjs'), 'utf8'), /<div class="table-wrap"><table class="projects spirality-docs sortable">/);
  // A table with no box of its own is the only one the phone rule makes scroll.
  has(/main :not\(\.table-wrap\) > table:not\(\[hidden\]\) \{ display: block; max-width: 100%; overflow-x: auto; \}/);
});

test('a command page wraps a long address and keeps its code blocks inside the screen', () => {
  has(/main \.command-steps \{ overflow-wrap: anywhere; \}/);
  has(/main \.command-steps :is\(th, td\) \{ overflow-wrap: break-word; \}/);
  has(/main \.command-steps pre \{ max-width: 100%; box-sizing: border-box; \}/);
});

test('this ticket adds no raw colours and no rule outside the phone query', () => {
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,6}\b|rgba?\(/);
  assert.equal((rules.match(/@media/g) ?? []).length, 1);
  assert.doesNotMatch(readFileSync(WEB('app.css'), 'utf8'), /SP-840/);
});
