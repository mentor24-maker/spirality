'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TYPES, STARTERS, OUTCOMES, CLASS_FIELDS, classValue, filedClass, countsAsFinished, NOT_FINISHED_OUTCOMES } = require('./ticketClass.js');

test('the agreed values, in order (SP-345)', () => {
  assert.deepEqual(TYPES, ['feature', 'fix', 'operational', 'documentation', 'ux']);
  assert.deepEqual(STARTERS, ['operator', 'client', 'agent']);
  assert.deepEqual(OUTCOMES, ['done', 'wont-do', 'duplicate', 'test']);
});

test('every value has a Title Case label', () => {
  for (const spec of Object.values(CLASS_FIELDS)) {
    for (const v of spec.values) assert.match(spec.labels[v], /^[A-Z]/, v);
    assert.equal(Object.keys(spec.labels).length, spec.values.length);
  }
});

test('classValue: case, spaces, underscores and apostrophes are forgiven', () => {
  assert.deepEqual(classValue('type', 'Feature'), { value: 'feature' });
  assert.deepEqual(classValue('outcome', "Won't do"), { value: 'wont-do' });
  assert.deepEqual(classValue('outcome', 'WONT_DO'), { value: 'wont-do' });
  assert.deepEqual(classValue('startedBy', ' agent '), { value: 'agent' });
});

test('classValue: null, empty and "none" are no value', () => {
  assert.deepEqual(classValue('type', null), { value: null });
  assert.deepEqual(classValue('type', ''), { value: null });
  assert.deepEqual(classValue('type', 'None'), { value: null });
});

test('classValue: anything else names the choices, and an unknown field is refused', () => {
  assert.match(classValue('type', 'bug').problem, /"bug" is not a type: feature, fix, operational, documentation, ux, or none\./);
  assert.match(classValue('size', 'big').problem, /not a ticket class field/);
});

test('filedClass: a loop sign-in files as an agent session, type never guessed (SP-346)', () => {
  assert.deepEqual(filedClass({ actorKind: 'machine', given: {} }), { startedBy: 'agent' });
  assert.deepEqual(filedClass({ actorKind: 'machine', given: { type: 'operational' } }), { startedBy: 'agent' });
});

test('filedClass: the operator files as operator; any other person as a client with type Fix', () => {
  assert.deepEqual(filedClass({ actorKind: 'human', isOperator: true, given: {} }), { startedBy: 'operator' });
  assert.deepEqual(filedClass({ actorKind: 'human', isOperator: false, given: {} }), { startedBy: 'client', type: 'fix' });
  assert.deepEqual(filedClass({ actorKind: 'human', isOperator: false, given: { type: 'feature' } }), { startedBy: 'client' });
});

test('filedClass: a field the filing names, even as none, is never replaced', () => {
  assert.deepEqual(filedClass({ actorKind: 'machine', given: { startedBy: 'operator' } }), {});
  assert.deepEqual(filedClass({ actorKind: 'human', isOperator: false, given: { startedBy: null } }), {});
  assert.deepEqual(filedClass({ actorKind: 'human', isOperator: false, given: { startedBy: 'client', type: null } }), {});
  assert.deepEqual(filedClass({ actorKind: 'human', isOperator: false, given: { startedBy: 'client' } }), { type: 'fix' });
});

test('a closed ticket counts as finished when it ended Done or with no ending recorded, never Won\'t do, Duplicate or Test (SP-347)', () => {
  assert.deepEqual(NOT_FINISHED_OUTCOMES, ['wont-do', 'duplicate', 'test']);
  for (const outcome of ['done', null, undefined, '', 'none']) assert.equal(countsAsFinished(outcome), true, String(outcome));
  for (const outcome of ['wont-do', "Won't do", 'duplicate', 'Test']) assert.equal(countsAsFinished(outcome), false, outcome);
  for (const outcome of NOT_FINISHED_OUTCOMES) assert.ok(OUTCOMES.includes(outcome), outcome);
});
