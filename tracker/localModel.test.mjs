import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmodSync, mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askLocalModel, answeredLine, localFirst, localModelConfig, DEFAULT_MODEL, DEFAULT_TIMEOUT_MS } from './localModel.mjs';
import { suggestTitles } from './titleSuggest.mjs';

const FIVE = ['Add a title suggester to the Add Task box', 'Suggest five titles from a description', 'Offer title choices when adding a task', 'Let the tracker suggest task titles', 'Show suggested titles on the Add Task box'];
const CLAUDE_FIVE = FIVE.map((t) => `Claude: ${t}`);

/** A stand-in Ollama: `handler(req, res, body)`; answers `{ url, hits, close }`. */
async function ollama(handler) {
  const hits = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { hits.push({ url: req.url, body: body ? JSON.parse(body) : null }); handler(req, res, body); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
const answer = (content) => (req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ message: { role: 'assistant', content } })); };

/** A stand-in `claude` that marks that it ran, then prints five titles. */
function stubClaude() {
  const dir = mkdtempSync(join(tmpdir(), 'stub-local-'));
  const command = join(dir, 'claude');
  const mark = join(dir, 'ran');
  writeFileSync(command, `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(mark)}, 'ran');
process.stdin.resume(); process.stdin.on('end', () => console.log(${JSON.stringify(CLAUDE_FIVE.join('\n'))}));
`);
  chmodSync(command, 0o755);
  return { command, ran: () => existsSync(mark), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the configuration reads the three variables, with defaults, and is null with no address', () => {
  assert.equal(localModelConfig({}), null);
  assert.equal(localModelConfig({ TRACKER_LOCAL_MODEL_URL: '  ' }), null);
  assert.deepEqual(localModelConfig({ TRACKER_LOCAL_MODEL_URL: 'http://mbp:11434/' }), { url: 'http://mbp:11434', model: DEFAULT_MODEL, timeoutMs: DEFAULT_TIMEOUT_MS });
  assert.deepEqual(localModelConfig({ TRACKER_LOCAL_MODEL_URL: 'http://x', TRACKER_LOCAL_MODEL: 'm', TRACKER_LOCAL_MODEL_TIMEOUT_MS: '1500' }), { url: 'http://x', model: 'm', timeoutMs: 1500 });
  assert.equal(localModelConfig({ TRACKER_LOCAL_MODEL_URL: 'http://x', TRACKER_LOCAL_MODEL_TIMEOUT_MS: 'soon' }).timeoutMs, DEFAULT_TIMEOUT_MS);
});

test('with no address set, no network call is made and Claude runs', async () => {
  const claude = stubClaude();
  let calls = 0;
  const lines = [];
  try {
    const titles = await suggestTitles({ description: 'x' }, { local: null, fetchImpl: () => { calls += 1; }, command: claude.command, log: (l) => lines.push(l) });
    assert.deepEqual(titles, CLAUDE_FIVE);
    assert.equal(calls, 0);
    assert.deepEqual(lines, ['suggest-titles: answered by claude (local: not-configured)']);
  } finally { claude.cleanup(); }
});

test('a good local answer is used and claude is never started', async () => {
  const srv = await ollama(answer(FIVE.join('\n')));
  const claude = stubClaude();
  const lines = [];
  try {
    const titles = await suggestTitles({ description: 'Fix the box', title: 'T' }, { local: { url: srv.url, model: 'qm', timeoutMs: 5000 }, command: claude.command, log: (l) => lines.push(l) });
    assert.deepEqual(titles, FIVE);
    assert.equal(claude.ran(), false);
    assert.equal(srv.hits[0].url, '/api/chat');
    assert.equal(srv.hits[0].body.model, 'qm');
    assert.equal(srv.hits[0].body.stream, false);
    assert.equal(srv.hits[0].body.messages[0].role, 'system');
    assert.match(srv.hits[0].body.messages[1].content, /Description: Fix the box\nTitle: T/);
    assert.deepEqual(lines, ['suggest-titles: answered by local qm']);
  } finally { await srv.close(); claude.cleanup(); }
});

for (const [name, why, make] of [
  ['non-200', 'unreachable', () => ollama((req, res) => { res.statusCode = 500; res.end('no'); })],
  ['text the reader rejects', 'bad-answer', () => ollama(answer('only one line'))],
  ['an empty answer', 'bad-answer', () => ollama(answer('  '))],
  ['slower than the limit', 'too-slow', () => ollama(() => {})],
]) {
  test(`local ${name} runs claude`, async () => {
    const srv = await make();
    const claude = stubClaude();
    const lines = [];
    const started = Date.now();
    try {
      const titles = await suggestTitles({ description: 'x' }, { local: { url: srv.url, model: 'qm', timeoutMs: 300 }, command: claude.command, log: (l) => lines.push(l) });
      assert.deepEqual(titles, CLAUDE_FIVE);
      assert.ok(claude.ran());
      assert.equal(lines[0], `suggest-titles: answered by claude (local: ${why})`);
      assert.ok(Date.now() - started < 5000, 'bounded by the limit');
    } finally { await srv.close(); claude.cleanup(); }
  });
}

test('a refused connection runs claude', async () => {
  const srv = await ollama(answer('x'));
  const url = srv.url;
  await srv.close();
  const claude = stubClaude();
  const lines = [];
  try {
    const titles = await suggestTitles({ description: 'x' }, { local: { url, model: 'qm', timeoutMs: 2000 }, command: claude.command, log: (l) => lines.push(l) });
    assert.deepEqual(titles, CLAUDE_FIVE);
    assert.equal(lines[0], 'suggest-titles: answered by claude (local: unreachable)');
  } finally { claude.cleanup(); }
});

test('askLocalModel and localFirst name why they refuse', async () => {
  await assert.rejects(askLocalModel({ system: 's', input: 'i' }, { config: null }), (e) => e.reason === 'not-configured');
  assert.equal((await localFirst({ system: 's', input: 'i', read: String }, { config: null })).reason, 'not-configured');
  assert.equal(answeredLine('j', { value: [], model: 'm' }), 'j: answered by local m');
});
