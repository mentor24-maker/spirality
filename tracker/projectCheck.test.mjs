import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkInput, readAnswer, askProject, TITLES_PER_PROJECT } from './projectCheck.mjs';

const projects = [
  { slug: 'sp', name: 'Spirality', tickets: [{ name: 'Old console fix' }, { name: 'Add Task bar on the Console' }] },
  { slug: 'rs', name: 'Reel Spinner', tickets: [{ name: 'Footage plates' }] },
];

test('checkInput carries the words, the filing project and each project\'s newest titles first', () => {
  const text = checkInput({ name: 'Console bar', description: 'details' }, 'rs', projects);
  assert.match(text, /^Filing into: rs\nTitle: Console bar\nDescription: details\n/);
  assert.ok(text.indexOf('Add Task bar on the Console') < text.indexOf('Old console fix'));
  const many = [{ slug: 'x', name: 'X', tickets: Array.from({ length: 100 }, (_, i) => ({ name: `t${i}` })) }];
  assert.equal(checkInput({ name: 'a' }, 'x', many).split('\n- ').length - 1, TITLES_PER_PROJECT);
});

test('readAnswer takes a visible slug or here, and refuses the rest', () => {
  assert.deepEqual(readAnswer('sp\n', 'rs', ['sp', 'rs']), { slug: 'sp' });
  assert.deepEqual(readAnswer('`sp`.', 'rs', ['sp', 'rs']), { slug: 'sp' });
  assert.deepEqual(readAnswer('Here', 'rs', ['sp', 'rs']), { here: true });
  assert.deepEqual(readAnswer('rs', 'rs', ['sp', 'rs']), { here: true });
  assert.ok(readAnswer('other', 'rs', ['sp', 'rs']).failed);
  assert.ok(readAnswer('', 'rs', ['sp', 'rs']).failed);
});

test('askProject reports a command that is not there as failed, never a throw', async () => {
  const r = await askProject({ name: 'x' }, 'rs', projects, { command: '/no/such/claude-670' });
  assert.ok(r.failed, JSON.stringify(r));
});
