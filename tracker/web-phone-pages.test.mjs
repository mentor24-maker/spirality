/**
 * Tests for the phone check of every page (SP-840): each page address the
 * server answers with the page is on the list in tracker/phonePages.mjs with
 * the check it passed, so a new page cannot skip the phone check. One file
 * per page (SP-352).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture } from './webTestKit.mjs';
import { PHONE_PAGES } from './phonePages.mjs';

const SERVER = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
const pageFileSource = /function pageFile\(pathname, accept = ''\) \{([^]*?)\n\}/.exec(SERVER)?.[1] ?? '';
/** The words in the address patterns pageFile tests, minus the ones that are files and not pages. */
const NOT_PAGES = new Set(['web', 'fields', 'accept', 'html', 'pathname', 'test', 'exec', 'return', 'index', 'const', 'null', 'Object', 'hasOwn', 'WEB_FILES']);
function pageWords() {
  const words = new Set();
  for (const m of pageFileSource.matchAll(/\/\^([^\n]*?)\$\/\.(?:test|exec)\(pathname\)/g)) {
    for (const w of m[1].replace(/\(\?!fields\$\)/g, '').matchAll(/[a-z][a-z-]*/g)) words.add(w[0]);
  }
  for (const w of NOT_PAGES) words.delete(w);
  return words;
}

test('the page list is read from pageFile, and finds the pages', () => {
  assert.ok(pageFileSource.length > 200, 'pageFile was found in server.mjs');
  const words = pageWords();
  for (const w of ['reporting', 'docs', 'usage', 'tasks', 'users', 'settings']) assert.ok(words.has(w), w);
});

test('every address pageFile answers with the page is on the phone list', () => {
  const listed = new Set(PHONE_PAGES.flatMap((p) => p.at.split('/').filter(Boolean)));
  // The first segment of a ticket address is its short letter, not a word of its own.
  const missing = [...pageWords()].filter((w) => !listed.has(w) && !['t'].includes(w));
  assert.deepEqual(missing, [], `page address words with no entry in tracker/phonePages.mjs: ${missing.join(', ')}`);
  assert.ok(PHONE_PAGES.some((p) => /^\/t\//.test(p.at)), 'a ticket page is listed');
});

test('every listed page names the check it passed, once, and the server answers it with the page', async () => {
  const seen = new Set();
  for (const p of PHONE_PAGES) {
    assert.ok(!seen.has(p.at), `${p.at} listed twice`);
    seen.add(p.at);
    assert.match(p.check, /390 and 360 pixels/);
  }
  const f = await fixture();
  try {
    for (const p of PHONE_PAGES) {
      const res = await fetch(`${f.url}${p.at}`, { headers: { accept: 'text/html' } });
      assert.equal(res.status, 200, `${p.at} answers with the page`);
      assert.match(res.headers.get('content-type'), /^text\/html/, p.at);
    }
  } finally { await f.cleanup(); }
});
