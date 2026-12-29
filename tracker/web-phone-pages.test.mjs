/**
 * Tests for the phone check of every page (SP-840): each page address the
 * server answers with the page is on the list in tracker/phonePages.mjs with
 * the check it passed, so a new page cannot skip the phone check, and an
 * entry cannot name something the demo does not have. The server's own lists
 * of page addresses are what pageFile reads, so an address cannot be served
 * without being in them. One file per page (SP-352).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture } from './webTestKit.mjs';
import { PHONE_PAGES } from './phonePages.mjs';
import { buildReport, dueWeek } from './progressReport.mjs';
import { PAGE_ADDRESSES, PAGE_HTML_ONLY_ADDRESSES, PAGE_HTML_ONLY_SHAPES, PAGE_SHAPES } from './server.mjs';

const listed = PHONE_PAGES.map((p) => p.at);
const ADDRESSES = [...PAGE_ADDRESSES, ...PAGE_HTML_ONLY_ADDRESSES];
const SHAPES = [...PAGE_SHAPES, ...PAGE_HTML_ONLY_SHAPES];

test('every whole address the server answers with the page is on the phone list', () => {
  const missing = ADDRESSES.filter((a) => !listed.includes(a));
  assert.deepEqual(missing, [], `addresses with no entry in tracker/phonePages.mjs: ${missing.join(', ')}`);
  assert.ok(ADDRESSES.includes('/reporting/usage') && ADDRESSES.includes('/docs'), 'the lists found the pages');
});

test('every address shape the server answers with the page has a listed address that fits it', () => {
  const missing = SHAPES.filter((re) => !listed.some((a) => re.test(a)));
  assert.deepEqual(missing.map(String), [], 'address shapes with no entry in tracker/phonePages.mjs');
});

test('a shape is one shape: none lists alternatives, so a new address cannot hide inside an old one', () => {
  for (const re of SHAPES) assert.doesNotMatch(re.source.replace(/\[[^\]]*\]/g, ''), /\|/, String(re));
});

test('every listed address is one the server answers with the page, and none is listed twice', () => {
  assert.equal(new Set(listed).size, listed.length, 'an address is listed twice');
  for (const a of listed) {
    assert.ok(ADDRESSES.includes(a) || SHAPES.some((re) => re.test(a)), `${a} is listed but the server does not answer it with the page`);
  }
  for (const p of PHONE_PAGES) assert.match(p.check, /390 and 360 pixels/, p.at);
});

test('every listed page reads only a ticket, project, document, command or report the demo has, and the server answers it', async () => {
  const f = await fixture();
  try {
    // The demo tracker writes earlier weeks' Dev Progress Reports on Alpha when it starts (tracker/demo.mjs); the fixture does not.
    const when = new Date(Date.now() - 7 * 24 * 60 * 60_000);
    f.store.saveProgressReport({ project: 'alpha', ...buildReport({ project: f.store.getProject('alpha'), ...dueWeek(when), tickets: f.store.listTickets('alpha'), liveMoves: f.store.statusMoves('alpha', 'live'), at: when.toISOString() }), at: when.toISOString() });
    for (const p of PHONE_PAGES) {
      const res = await fetch(`${f.url}${p.at}`, { headers: { accept: 'text/html' } });
      assert.equal(res.status, 200, `${p.at} answers with the page`);
      assert.match(res.headers.get('content-type'), /^text\/html/, p.at);
      const n = p.needs ?? {};
      if (n.ticket) assert.equal((await f.call('GET', `/tickets/${n.ticket}`)).status, 200, `${p.at}: the demo has no ticket ${n.ticket}`);
      if (n.project) assert.equal((await f.call('GET', `/projects/${n.project}`)).status, 200, `${p.at}: the demo has no project ${n.project}`);
      if (n.doc) {
        const files = (await f.call('GET', '/documentation')).body?.files ?? [];
        assert.ok(JSON.stringify(files).includes(n.doc), `${p.at}: the demo has no documentation file ${n.doc}`);
      }
      if (n.command) {
        const cmds = (await f.call('GET', '/commands')).body?.commands ?? [];
        assert.ok(cmds.some((c) => c.name === n.command), `${p.at}: the demo has no command ${n.command}`);
      }
      if (n.report) assert.equal((await f.call('GET', `/projects/${n.report.project}/progress-reports/${n.report.id}`)).status, 200, `${p.at}: the demo has no such progress report`);
    }
  } finally { await f.cleanup(); }
});

test('pageFile names no page address of its own: it reads the lists, so a page cannot be served unlisted', () => {
  const server = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
  const body = /\nfunction pageFile\(pathname, accept = ''\) \{([^]*?)\n\}/.exec(server)?.[1] ?? '';
  assert.ok(body.length > 100, 'pageFile was found in server.mjs');
  const own = body.replace(/\/\^\\\/web\\\/\(\[\^\/\]\+\)\$\//, '').split('\n').filter((l) => !l.trim().startsWith('//'));
  for (const line of own) {
    assert.doesNotMatch(line, /pathname\s*===|\/\^\\\/|\.includes\('\//, `pageFile holds an address of its own, add it to the lists exported from server.mjs instead: ${line.trim()}`);
  }
});
