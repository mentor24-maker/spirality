'use strict';

// SP-296: loop-build skipped SP-25, a hand-run-only ticket, for 31 hours on
// reasons copied from its newest comment after both blockers had cleared.
// The fix is a rule in the loop-build skill; these tests fail if any part of
// that rule leaves the skill text.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SKILL = path.join(__dirname, '..', '.claude', 'skills', 'loop-build', 'SKILL.md');
const skill = fs.readFileSync(SKILL, 'utf8');

// Just the hand-run rule: from its heading to the next bold paragraph that
// opens step 1's Rework instructions.
function handRunRule() {
  const start = skill.indexOf('**A `Queued` ticket for a hand-run session only.**');
  assert.ok(start >= 0, 'the loop-build skill has a rule for hand-run-only tickets');
  const end = skill.indexOf('**On a `Rework` ticket', start);
  assert.ok(end > start, 'the hand-run rule sits in step 1, before the Rework instructions');
  return skill.slice(start, end).replace(/\s+/g, ' ');
}

test('the hand-run rule says to re-check every named blocker each pass', () => {
  const rule = handRunRule();
  assert.match(rule, /re-check, every pass/);
  assert.match(rule, /every id on its `Waits on:` line/);
  assert.match(rule, /newest hold-back comment names/);
  assert.match(rule, /Re-check each blocker now, never by copying the last comment/);
});

test('the hand-run rule hands the ticket to Dane with ask once every blocker has cleared', () => {
  const rule = handRunRule();
  assert.match(rule, /All cleared:\*\* hand the ticket to Dane with `ask --status "Needs your input"`/);
  assert.match(rule, /ready for a hand-run session/);
  assert.match(rule, /the pass does not build it/);
});

test('a skip note names only the blockers still open, and how each was checked', () => {
  const rule = handRunRule();
  assert.match(rule, /names only the blockers still open, each with what was checked/);
  assert.match(rule, /Never "nothing has changed since …" on its own/);
});

test('an unreadable blocker is named as unreadable and never counted as cleared', () => {
  const rule = handRunRule();
  assert.match(rule, /A blocker that cannot be checked\*\*/);
  assert.match(rule, /name it in the skip note as unreadable/);
  assert.match(rule, /never counted as cleared/);
});

test('the same skip comment is not repeated every pass', () => {
  const rule = handRunRule();
  assert.match(rule, /Do not repeat the same skip comment every pass/);
  assert.match(rule, /only when the still-open blockers differ from what the newest note already says/);
});

test('the pass never claims a hand-run ticket and re-checks by reading (SP-704)', () => {
  const rule = handRunRule();
  assert.match(rule, /The pass never claims it/);
  assert.match(rule, /`claim` refuses it with exit 3/);
  assert.match(rule, /it never claims it/);
  assert.match(rule, /write nothing to the ticket at all/);
  assert.match(rule, /For each `skipped <id>:\s+hand-run session only` line the queue prints/);
});

test('a card is never re-posted for a choice Dane already answered (SP-704)', () => {
  const rule = handRunRule();
  assert.match(rule, /read its `comments`/);
  assert.match(rule, /already answered a card on the same choice, act on his answer and post no new card/);
});

test('a listed ticket that says it in other words is never built either (SP-704)', () => {
  const rule = handRunRule();
  assert.match(rule, /A listed ticket that says it in other words is never built either/);
  assert.match(rule, /A ticket the queue DID list, whose description says in other words that only a hand-run session may build it/);
  assert.match(rule, /is never built: the pass reads the meaning, whatever the wording/);
  assert.match(rule, /add the line `Only a hand-run session may build this ticket: <why,\s+from its description>` to the description with `describe`/);
  assert.match(rule, /hand it back with `status --status Queued --if-status Building`/);
  assert.match(rule, /from then on the queue skips it/);
});
