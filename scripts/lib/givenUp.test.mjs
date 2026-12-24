import test from 'node:test';
import assert from 'node:assert/strict';
import { isGivenUp } from './givenUp.mjs';

const OP = 7;
const loop = (date, text) => ({ id: String(date), date, comment_text: text, user: { id: 9, kind: 'machine' } });
const dane = (date, text = 'go') => ({ id: String(date), date, comment_text: text, user: { id: OP, kind: 'human' } });
const person = (date, text) => ({ id: String(date), date, comment_text: text, user: { id: 8, kind: 'human' } });

test('a newest GAVE UP note is given up', () => {
  assert.equal(isGivenUp([loop(1, 'hello'), loop(2, 'loop-intake GAVE UP: step 3')], OP), true);
});
test("the operator's later comment makes it fresh", () => {
  assert.equal(isGivenUp([loop(1, 'loop-intake GAVE UP: x'), dane(2)], OP), false);
});
test('a FAILED note above an older GAVE UP below his comment is not given up', () => {
  assert.equal(isGivenUp([loop(1, 'loop-intake GAVE UP: x'), dane(2), loop(3, 'loop-intake FAILED: y')], OP), false);
});
test('a newer FAILED note beats an older GAVE UP without his comment between', () => {
  assert.equal(isGivenUp([loop(1, 'loop-intake GAVE UP: x'), loop(2, 'loop-intake FAILED: y')], OP), false);
});
test("a person's GAVE UP note never counts", () => {
  assert.equal(isGivenUp([person(1, 'loop-intake GAVE UP: x')], OP), false);
});
test('no note, no comments, or an unknown author is not given up', () => {
  assert.equal(isGivenUp([], OP), false);
  assert.equal(isGivenUp(undefined, OP), false);
  assert.equal(isGivenUp([{ id: '1', date: 1, comment_text: 'loop-intake GAVE UP: x' }], OP), false);
});
