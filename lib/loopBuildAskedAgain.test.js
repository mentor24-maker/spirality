'use strict';

// SP-474: on CAS-28 Dane answered a card, and the next build pass, finding the
// step behind his answer was another project's work, posted him a new card
// re-asking the same thing in other words. The fix is a rule in the loop-build
// skill and a paragraph in the loop contract; these tests fail if either part
// leaves the text.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const skill = fs.readFileSync(path.join(ROOT, '.claude', 'skills', 'loop-build', 'SKILL.md'), 'utf8');
const contract = fs.readFileSync(path.join(ROOT, 'docs', 'LOOP_CONTRACT.md'), 'utf8');

// Just the rule: from its heading to the next bold paragraph after its "Why:".
function askedAgainRule() {
  const start = skill.indexOf('**Never ask him again what he has already answered');
  assert.ok(start >= 0, 'the loop-build skill has the rule against re-asking an answered question');
  const why = skill.indexOf('Why:', start);
  assert.ok(why > start, 'the rule gives its why');
  const end = skill.indexOf('\n**', why);
  assert.ok(end > why, 'the rule ends before the next bold paragraph');
  return skill.slice(start, end).replace(/\s+/g, ' ');
}

test('the rule sits beside the hand-offs that are genuinely his', () => {
  const handOffs = skill.indexOf('**Hand-offs that are genuinely his**');
  const rule = skill.indexOf('**Never ask him again what he has already answered');
  const secret = skill.indexOf('**A real secret value goes in on the Doppler dashboard');
  assert.ok(handOffs >= 0 && rule > handOffs && secret > rule);
});

test('before any ask, a pass reads the comments for an answer he already gave', () => {
  const rule = askedAgainRule();
  assert.match(rule, /Before any `ask`, read the ticket's `comments` for an answer of Dane's to the same question/);
  assert.match(rule, /work this lane may not do/);
  assert.match(rule, /do not offer him the options again, reworded or not/);
});

test('it writes a plain note naming his choice, the step and who takes it', () => {
  const rule = askedAgainRule();
  assert.match(rule, /one plain note instead of a card/);
  assert.match(rule, /naming his choice, the step it needs and who must take it/);
  assert.match(rule, /"You chose A\. That needs a hand-run session to <the step>; nothing for you to decide\."/);
});

test('the ticket waits for a hand-run session and the step is filed where the work belongs', () => {
  const rule = askedAgainRule();
  assert.match(rule, /Leave the ticket where a hand-run session will find it/);
  assert.match(rule, /file the step as its own ticket in the queue of the project that owns the work/);
  assert.match(rule, /waiting on nothing new from him/);
});

test('a card that must still go to him names the answer it builds on and asks only what is new', () => {
  const rule = askedAgainRule();
  assert.match(rule, /opens with the answer it builds on \("You chose A on <date>"\)/);
  assert.match(rule, /asks only for what is new, never the same options again/);
});

test('the rule names no project: it speaks of this lane and the project that owns the work', () => {
  const rule = askedAgainRule();
  const beforeWhy = rule.slice(0, rule.indexOf('Why:'));
  assert.doesNotMatch(beforeWhy, /Cassidy|StarCaster|WaveCenter|Spirality release/);
});

test('the loop contract carries the rule with CAS-28 as its why', () => {
  const start = contract.indexOf('### What may be handed to Dane at all');
  assert.ok(start >= 0);
  const end = contract.indexOf('\n### ', start + 1);
  const section = contract.slice(start, end).replace(/\s+/g, ' ');
  assert.match(section, /A question Dane has already answered is never put to him again/);
  assert.match(section, /opens with the answer it builds on and asks only for what is new/);
  assert.match(section, /CAS-28/);
  assert.match(section, /2026-11-30/);
});
