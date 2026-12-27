/**
 * Tests for the Related Tasks ranking (SP-778): tracker/relatedTasks.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relatedTasks, ticketText, RELATED_MOST, MIN_TYPED_WORDS } from './relatedTasks.mjs';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();
let n = 0;
/** A ticket: `over` replaces any field. */
function t(id, name, over = {}) {
  n += 1;
  return { id, project: 'sp', projectName: 'Spirality', name, description: '', status: 'Queued', tags: [], type: null, createdAt: daysAgo(60 + n), ...over };
}
const ids = (r) => r.rows.map((x) => x.id);
const ask = (tickets, input) => relatedTasks({ tickets, now: NOW, ...input });

test('ticketText reads the title, the words under Asked and Brief, never the headings\' boilerplate', () => {
  const x = ticketText({ name: 'Title', description: '## Asked\n```\nhis words\n```\n\n## Scope\nboilerplate\n\n## Brief\nthe brief' });
  assert.equal(x.title, 'Title');
  assert.match(x.body, /his words/);
  assert.match(x.body, /the brief/);
  assert.doesNotMatch(x.body, /boilerplate/);
  assert.match(ticketText({ name: 'x', description: 'no headings here' }).body, /no headings here/);
});

test('nothing typed and no ticket open relates to nothing; one counting word is not enough', () => {
  const all = [t('SP-1', 'Colour the tiles')];
  assert.deepEqual(ask(all, {}), { basis: 'none', rows: [] });
  assert.equal(ask(all, { name: 'tiles' }).basis, 'none');
  assert.equal(MIN_TYPED_WORDS, 2);
});

test('a ticket in the same series ranks above every other, however many words the other shares', () => {
  const all = [
    t('SP-1', 'Console tiles colour feature'),
    t('SP-2', 'Unrelated plumbing', { description: 'Waits on: SP-1' }),
    t('SP-3', 'Console tiles colour feature again'),
    ...Array.from({ length: 12 }, (_, i) => t(`SP-${10 + i}`, `Other filler ${i} thing`)),
  ];
  const r = ask(all, { ticket: 'SP-1' });
  assert.equal(r.basis, 'ticket');
  assert.deepEqual(r.rows[0], { id: 'SP-2', name: 'Unrelated plumbing', status: 'Queued', project: 'sp', projectName: 'Spirality', reason: 'Same series' });
  assert.equal(r.rows[1].id, 'SP-3');
  assert.notEqual(r.rows[1].reason, 'Same series');
});

test('a Waits on chain is followed both ways, across projects, and a loop does not hang', () => {
  const all = [
    t('SP-1', 'Alpha one', { description: 'Waits on: SP-2' }),
    t('SP-2', 'Beta two', { description: 'Waits on: SP-3' }),
    t('SP-3', 'Gamma three', { description: 'Waits on: SP-1' }),
    t('WC-4', 'Delta four', { project: 'wc', projectName: 'WaveCenter', description: 'Waits on: SP-3' }),
    t('SP-5', 'Elsewhere five'),
  ];
  const series = (id) => ask(all, { ticket: id }).rows.filter((x) => x.reason === 'Same series').map((x) => x.id).sort();
  assert.deepEqual(series('SP-2'), ['SP-1', 'SP-3', 'WC-4']);
  assert.deepEqual(series('WC-4'), ['SP-1', 'SP-2', 'SP-3']);
  assert.deepEqual(ids(ask(all, { ticket: 'SP-1' })).slice(0, 3).sort(), ['SP-2', 'SP-3', 'WC-4'], 'the series, before anything else');
});

test('tickets sliced from one request are a series', () => {
  const asked = (w) => `## Asked\n\`\`\`\n${w}\n\`\`\`\n`;
  const all = [t('SP-1', 'First slice', { description: asked('one request') }), t('SP-2', 'Second slice', { description: asked('one request') }), t('SP-3', 'Other', { description: asked('another') })];
  assert.deepEqual(ask(all, { ticket: 'SP-1' }).rows[0], { id: 'SP-2', name: 'Second slice', status: 'Queued', project: 'sp', projectName: 'Spirality', reason: 'Same series' });
  assert.notEqual(ask(all, { ticket: 'SP-1' }).rows.find((x) => x.id === 'SP-3')?.reason, 'Same series');
});

test('typed words: a ticket id puts that ticket (Mentioned) and its series first', () => {
  const all = [
    t('SP-721', 'Plain title'),
    t('SP-722', 'Queued after', { description: 'Waits on: SP-721' }),
    t('SP-9', 'Console tiles by feature colour', { description: '' }),
    ...Array.from({ length: 10 }, (_, i) => t(`SP-${100 + i}`, `Filler ${i} stuff`)),
  ];
  const r = ask(all, { name: '', description: 'Colour the Console tiles by feature, like SP-721' });
  assert.deepEqual(r.rows.slice(0, 3).map((x) => [x.id, x.reason]), [['SP-721', 'Mentioned'], ['SP-722', 'Same series'], ['SP-9', 'Similar words']]);
});

test('with no series, shared rare words or files outrank sharing only the type or the date', () => {
  const all = [
    t('SP-1', 'Quarterly zebra export', { createdAt: daysAgo(1) }),
    t('SP-2', 'Zebra export page', { createdAt: daysAgo(80) }),
    t('SP-3', 'Something else', { type: 'feature', createdAt: daysAgo(1) }),
    ...Array.from({ length: 10 }, (_, i) => t(`SP-${20 + i}`, `Filler ${i} stuff`)),
  ];
  const r = ask(all, { ticket: 'SP-1' });
  assert.equal(r.rows[0].id, 'SP-2');
  assert.equal(r.rows[0].reason, 'Similar words');
  const files = [
    t('SP-1', 'Alpha', { description: '## Asked\n```\nalpha\n```\n\n## Scope\nLikely files: tracker/a.mjs', type: 'fix' }),
    t('SP-2', 'Beta', { description: '## Asked\n```\nbeta\n```\n\n## Scope\nLikely files: tracker/a.mjs, tracker/b.mjs', createdAt: daysAgo(300) }),
    t('SP-3', 'Gamma', { type: 'fix', createdAt: daysAgo(1) }),
    ...Array.from({ length: 10 }, (_, i) => t(`SP-${20 + i}`, `Filler ${i} stuff`)),
  ];
  const f = ask(files, { ticket: 'SP-1' });
  assert.deepEqual(f.rows.slice(0, 2).map((x) => [x.id, x.reason]), [['SP-2', 'Same files'], ['SP-3', 'Same type']]);
});

test('an open pull request\'s recorded files count as the ticket\'s files', () => {
  const all = [t('SP-1', 'Alpha'), t('SP-2', 'Beta')];
  const r = ask(all, { ticket: 'SP-1', prFiles: [{ ticket: 'SP-1', files: ['x.mjs'] }, { ticket: 'SP-2', files: ['x.mjs'] }] });
  assert.equal(r.rows[0].reason, 'Same files');
});

test('tags and topics, type and time are reasons too; type and time fill the places left', () => {
  const all = [
    t('SP-1', 'Alpha', { tags: ['ui'], type: 'fix', createdAt: daysAgo(1) }),
    t('SP-2', 'Beta', { tags: ['ui'], createdAt: daysAgo(200) }),
    t('SP-3', 'Gamma', { createdAt: daysAgo(200) }),
    t('SP-4', 'Delta', { type: 'fix', createdAt: daysAgo(200) }),
    t('SP-5', 'Epsilon', { createdAt: daysAgo(2) }),
  ];
  const topics = new Map([['SP-1', [{ name: 'Console' }]], ['SP-3', [{ name: 'Console' }]]]);
  const r = ask(all, { ticket: 'SP-1', topics });
  assert.deepEqual(r.rows.map((x) => [x.id, x.reason]), [['SP-3', 'Same topic'], ['SP-2', 'Same tag'], ['SP-5', 'Filed near the same time'], ['SP-4', 'Same type']]);
});

test('at most seven rows, none repeated, never the ticket being viewed, each with one reason; Live reads Live', () => {
  const all = [t('SP-1', 'Zebra export thing'), ...Array.from({ length: 20 }, (_, i) => t(`SP-${2 + i}`, `Zebra export thing ${i}`, { status: i % 2 ? 'Live' : 'Queued' }))];
  const r = ask(all, { ticket: 'SP-1' });
  assert.equal(r.rows.length, RELATED_MOST);
  assert.equal(new Set(ids(r)).size, r.rows.length);
  assert.ok(!ids(r).includes('SP-1'));
  assert.ok(r.rows.every((x) => typeof x.reason === 'string' && x.reason));
  assert.ok(r.rows.some((x) => x.status === 'Live'));
});

test('the picked project bounds the scored rest, but a series may cross into another project', () => {
  const all = [
    t('SP-1', 'Zebra export thing'),
    t('WC-1', 'Zebra export thing too', { project: 'wc', projectName: 'WaveCenter' }),
    t('SP-2', 'Zebra export thing also'),
    t('WC-2', 'Linked', { project: 'wc', projectName: 'WaveCenter', description: 'Waits on: SP-1' }),
  ];
  const r = ask(all, { ticket: 'SP-1', project: 'sp' });
  assert.deepEqual(ids(r), ['WC-2', 'SP-2']);
  assert.ok(ids(ask(all, { ticket: 'SP-1' })).includes('WC-1'), 'with no project every visible project is searched');
});

test('only the tickets given are ever named: a mention of one the person cannot see names nothing', () => {
  const all = [t('SP-1', 'Zebra export thing'), t('SP-2', 'Zebra export thing two')];
  const r = ask(all, { name: 'Zebra export thing like WC-99', description: '' });
  assert.ok(ids(r).every((id) => id.startsWith('SP-')));
});

test('every word from a ticket is returned as plain text for the page to escape', () => {
  const r = ask([t('SP-1', 'Zebra export <b>x</b>'), t('SP-2', 'Zebra export thing')], { ticket: 'SP-2' });
  assert.equal(r.rows[0].name, 'Zebra export <b>x</b>');
});

test('typed words lead over the open ticket\'s own series: unrelated words do not show the series (review of SP-778)', () => {
  const all = [
    t('SP-1', 'Open ticket'),
    t('SP-2', 'Series member', { description: 'Waits on: SP-1' }),
    t('SP-3', 'Weekly report email investors'),
  ];
  const r = ask(all, { ticket: 'SP-1', name: 'Send weekly report email to investors' });
  assert.equal(r.basis, 'words');
  assert.deepEqual(ids(r), ['SP-3']);
});

test('a typed ticket id alone is enough to relate to', () => {
  const all = [t('SP-721', 'Something'), t('SP-722', 'Next', { description: 'Waits on: SP-721' })];
  const r = ask(all, { description: 'like SP-721' });
  assert.equal(r.basis, 'words');
  assert.deepEqual(r.rows.map((x) => [x.id, x.reason]), [['SP-721', 'Mentioned'], ['SP-722', 'Same series']]);
});
