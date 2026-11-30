/**
 * SP-441: the project Overview page shows the codebase's size, read from
 * GitHub through `gh` and kept an hour. The GitHub read is always a
 * stand-in here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { seedDemo, tickingClock, demoCodeSize, DEMO_LANGUAGES } from './demoData.mjs';
import { CLOSE_PHRASE, GO_PHRASE, startServer } from './server.mjs';
import { ghLanguages, codeSizeOf, codeSizeCache, normalLanguages, CODE_SIZE_KEEP_MS, TOP_LANGUAGES } from './codeSize.mjs';
import { codeSizeText, bytesText } from './web/render.mjs';

// ── The read ─────────────────────────────────────────────────────────────────

test('ghLanguages asks gh for the repository\'s languages and reads the bytes per language', async () => {
  const calls = [];
  const run = (cmd, args, opts, done) => { calls.push({ cmd, args, opts }); done(null, '{"JavaScript":1650000,"Shell":180000}\n'); };
  assert.deepEqual(await ghLanguages({ run })({ repo: 'owner/name' }), { JavaScript: 1650000, Shell: 180000 });
  assert.equal(calls[0].cmd, 'gh');
  assert.deepEqual(calls[0].args, ['api', 'repos/owner/name/languages']);
  assert.ok(calls[0].opts.timeout > 0, 'a slow GitHub cannot hold the page forever');
});

test('ghLanguages answers null, never a zero, when the read fails in any way', async () => {
  const failing = [
    (c, a, o, done) => done(new Error('gh: not signed in'), ''),
    (c, a, o, done) => done(null, 'not json'),
    (c, a, o, done) => done(null, '[1,2]'),
    (c, a, o, done) => done(null, '{"JavaScript":"lots"}'),
    (c, a, o, done) => done(null, '{"JavaScript":-4}'),
    () => { throw new Error('spawn gh ENOENT'); },
  ];
  for (const run of failing) assert.equal(await ghLanguages({ run })({ repo: 'owner/name' }), null);
  let asked = false;
  const run = (c, a, o, done) => { asked = true; done(null, '{}'); };
  for (const repo of [null, '', 'no-slash', '../../etc', 'owner/name/extra']) {
    assert.equal(await ghLanguages({ run })({ repo }), null, `${repo}: never asked`);
  }
  assert.equal(asked, false);
});

test('normalLanguages keeps only an object of whole byte counts', () => {
  assert.deepEqual(normalLanguages({ Go: 10, C: 0 }), { Go: 10, C: 0 });
  assert.deepEqual(normalLanguages({}), {});
  for (const v of [null, undefined, 42, 'x', [], { Go: 1.5 }, { Go: null }]) assert.equal(normalLanguages(v), null);
});

// ── The answer as the page shows it ──────────────────────────────────────────

test('codeSizeOf gives the total and the top three languages, largest first, with their share', () => {
  const size = codeSizeOf('owner/name', DEMO_LANGUAGES);
  assert.equal(size.state, 'read');
  assert.equal(size.bytes, 1_650_000 + 180_000 + 52_000 + 8_000);
  assert.equal(size.languages.length, TOP_LANGUAGES);
  assert.deepEqual(size.languages.map((l) => l.name), ['JavaScript', 'Shell', 'CSS']);
  assert.ok(Math.abs(size.languages[0].share - 1_650_000 / size.bytes) < 1e-9);
  assert.deepEqual(codeSizeOf('owner/name', { B: 5, A: 5 }).languages.map((l) => l.name), ['A', 'B'], 'a tie goes by name');
  assert.deepEqual(codeSizeOf('owner/name', {}), { state: 'read', bytes: 0, languages: [] }, 'an empty repository is a real zero');
  assert.deepEqual(codeSizeOf('owner/name', null), { state: 'unread' }, 'a failed read is never a zero');
  assert.deepEqual(codeSizeOf(null, DEMO_LANGUAGES), { state: 'none' }, 'no repository');
});

test('the page says the size and languages, "No repository", or "Could not be read"', () => {
  const shown = codeSizeText(codeSizeOf('owner/name', DEMO_LANGUAGES));
  assert.match(shown, /<strong>1\.9 MB<\/strong> of code/);
  assert.match(shown, /JavaScript 87%, Shell 10%, CSS 3%/);
  assert.match(codeSizeText({ state: 'none' }), /No repository/);
  for (const size of [{ state: 'unread' }, null, undefined]) {
    assert.match(codeSizeText(size), /Could not be read/);
    assert.doesNotMatch(codeSizeText(size), /\d/, 'never a number for a failed read');
  }
  assert.match(codeSizeText(codeSizeOf('o/n', { '<b>': 10 })), /&lt;b&gt;/, 'a language name is text, never markup');
  assert.deepEqual([bytesText(0), bytesText(1), bytesText(800), bytesText(52_000), bytesText(1_890_000), bytesText(2_400_000_000)],
    ['0 bytes', '1 byte', '800 bytes', '52 KB', '1.9 MB', '2.4 GB']);
});

// ── The hour ─────────────────────────────────────────────────────────────────

test('the cache asks GitHub at most once an hour per repository, a failed read included', async () => {
  let at = 1_000_000;
  const asked = [];
  let answer = { JavaScript: 100 };
  const cache = codeSizeCache({ read: async ({ repo }) => { asked.push(repo); return answer; }, now: () => at });
  assert.equal((await cache.sizeOf('owner/name')).bytes, 100);
  answer = { JavaScript: 200 };
  at += CODE_SIZE_KEEP_MS - 1;
  assert.equal((await cache.sizeOf('Owner/Name')).bytes, 100, 'kept within the hour, whatever the case');
  assert.equal(asked.length, 1);
  at += 1;
  assert.equal((await cache.sizeOf('owner/name')).bytes, 200, 'asked again after the hour');
  assert.equal(asked.length, 2);

  const failing = codeSizeCache({ read: async () => { asked.push('fail'); throw new Error('unreachable'); }, now: () => at });
  assert.deepEqual(await failing.sizeOf('owner/name'), { state: 'unread' });
  assert.deepEqual(await failing.sizeOf('owner/name'), { state: 'unread' });
  assert.equal(asked.filter((a) => a === 'fail').length, 1, 'a failure is kept too, so a down GitHub is asked once an hour');

  const none = await cache.sizeOf(null);
  assert.deepEqual(none, { state: 'none' });
  assert.equal(asked.length, 3, 'no repository: never asked');
});

test('two loads at once share a single read', async () => {
  let reads = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const cache = codeSizeCache({ read: async () => { reads += 1; await gate; return { Go: 5 }; } });
  const both = Promise.all([cache.sizeOf('owner/name'), cache.sizeOf('owner/name')]);
  release();
  const [a, b] = await both;
  assert.equal(reads, 1);
  assert.deepEqual(a, b);
});

test('codeSizeCache needs a read function', () => {
  assert.throws(() => codeSizeCache({}), TypeError);
});

// ── The Overview page's answer ───────────────────────────────────────────────

async function fixture({ readCodeSize } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'code-size-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  const seed = seedDemo(store, { operatorName: 'Dane', clock });
  let at = 5_000_000;
  const server = await startServer({ store, port: 0, mergePhrase: 'merge', closePhrase: CLOSE_PHRASE, goPhrase: GO_PHRASE, now: () => at, ...(readCodeSize ? { readCodeSize } : {}) });
  const url = `http://127.0.0.1:${server.address().port}`;
  const overview = async (slug) => {
    const res = await fetch(`${url}/projects/${slug}/overview`, { headers: { authorization: `Bearer ${seed.token}` } });
    assert.equal(res.status, 200);
    return (await res.json()).metrics.codeSize;
  };
  const cleanup = async () => {
    await new Promise((r) => server.close(r));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { store, overview, tick: (ms) => { at += ms; }, cleanup };
}

test('the Overview page carries the size; a second load within the hour does not run gh again', async () => {
  const calls = [];
  const run = (cmd, args, opts, done) => { calls.push(args.join(' ')); done(null, JSON.stringify(DEMO_LANGUAGES)); };
  const f = await fixture({ readCodeSize: ghLanguages({ run }) });
  try {
    f.store.updateProject('alpha', { repo: 'owner/name' });
    const first = await f.overview('alpha');
    assert.equal(first.state, 'read');
    assert.equal(first.bytes, 1_890_000);
    assert.deepEqual(first.languages.map((l) => l.name), ['JavaScript', 'Shell', 'CSS']);
    assert.deepEqual(await f.overview('alpha'), first);
    assert.deepEqual(calls, ['api repos/owner/name/languages'], 'gh ran once');
    f.tick(CODE_SIZE_KEEP_MS);
    await f.overview('alpha');
    assert.equal(calls.length, 2, 'asked again after the hour');
    assert.deepEqual(await f.overview('beta'), { state: 'none' }, 'a project with no repository');
    assert.equal(calls.length, 2, 'and gh is never run for it');
  } finally {
    await f.cleanup();
  }
});

test('a failed read reads as "unread" on the Overview page, never a zero, and the rest of the page still answers', async () => {
  const run = (cmd, args, opts, done) => done(new Error('GitHub could not be reached'), '');
  const f = await fixture({ readCodeSize: ghLanguages({ run }) });
  try {
    f.store.updateProject('alpha', { repo: 'owner/name' });
    assert.deepEqual(await f.overview('alpha'), { state: 'unread' });
  } finally {
    await f.cleanup();
  }
  const bare = await fixture();
  try {
    bare.store.updateProject('alpha', { repo: 'owner/name' });
    assert.deepEqual(await bare.overview('alpha'), { state: 'unread' }, 'no reader: not read, never a guess');
  } finally {
    await bare.cleanup();
  }
});

test('the demo shows a made-up size from its stand-in, never GitHub', async () => {
  assert.deepEqual(await demoCodeSize({ repo: 'owner/name' }), { ...DEMO_LANGUAGES });
  const f = await fixture({ readCodeSize: demoCodeSize });
  try {
    f.store.updateProject('alpha', { repo: 'owner/name' });
    const size = await f.overview('alpha');
    assert.equal(size.state, 'read');
    assert.equal(size.bytes, 1_890_000);
  } finally {
    await f.cleanup();
  }
});

test('the demo and the live server each give the Overview page a size reader', async () => {
  const { readFileSync } = await import('node:fs');
  const demo = readFileSync(new URL('./demo.mjs', import.meta.url), 'utf8');
  const server = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
  assert.match(demo, /readCodeSize: demoCodeSize,/);
  assert.match(server, /readPrState: ghPrState\(\), readCodeSize: ghLanguages\(\),/);
  const page = readFileSync(new URL('./web/page-projects.mjs', import.meta.url), 'utf8');
  assert.match(page, /<dt>Codebase Size<\/dt><dd>\$\{codeSizeText\(m\.codeSize\)\}<\/dd>/);
});
