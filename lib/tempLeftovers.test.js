'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SPIRALITY_PREFIXES, DAY_MS, manifestPrefixesProblem, matchStart, matchTicket, ticketPrefixes, decide } = require('./tempLeftovers.js');

const NOW = Date.parse('2026-12-21T12:00:00Z');
const UID = 501;
const starts = ['ophandoff-', 'door', 'onboard-*-'];
const OLD = NOW - DAY_MS - 1000;
const facts = (over = {}) => ({ name: 'ophandoff-aB3xZ9', isLink: false, uid: UID, newestMs: OLD, inUse: false, ...over });
const run = (over, s = starts) => decide(facts(over), { starts: s, now: NOW, uid: UID });

test('a listed start with its random ending, old, ours and idle is removed', () => {
  const v = run();
  assert.equal(v.action, 'remove');
  assert.equal(v.start, 'ophandoff-');
});

test('an unlisted name is ignored: never kept, never named', () => {
  assert.equal(run({ name: 'com.apple.something' }).action, 'ignore');
  assert.equal(run({ name: 'TemporaryItems' }).action, 'ignore');
});

test('a listed start without the random ending is ignored', () => {
  for (const name of ['ophandoff-', 'ophandoff-abc', 'ophandoff-abcdefg', 'ophandoff-ab_def', 'xophandoff-aB3xZ9', 'ophandoff-aB3xZ9.log']) {
    assert.equal(run({ name }).action, 'ignore', name);
  }
});

test('a very common word is listed only with its six-character ending required', () => {
  assert.equal(run({ name: 'door' }).action, 'ignore');
  assert.equal(run({ name: 'doors' }).action, 'ignore');
  assert.equal(run({ name: 'doorway' }).action, 'ignore');
  assert.equal(run({ name: 'doorAb12Z9' }).action, 'remove');
});

test('a start with a name in the middle matches only with something there and the ending', () => {
  assert.equal(run({ name: 'onboard-wc-aB3xZ9' }).action, 'remove');
  assert.equal(run({ name: 'onboard--aB3xZ9' }).action, 'ignore');
  assert.equal(run({ name: 'onboard-aB3xZ9' }).action, 'ignore');
});

test('the longest start wins', () => {
  assert.equal(matchStart('ophandoff-wt-aB3xZ9', ['ophandoff-', 'ophandoff-wt-']), 'ophandoff-wt-');
  assert.equal(matchStart('ophandoff-aB3xZ9', ['ophandoff-', 'ophandoff-wt-']), 'ophandoff-');
});

test('an entry under a day old is kept', () => {
  const v = run({ newestMs: NOW - DAY_MS + 1000 });
  assert.equal(v.action, 'keep');
  assert.match(v.reason, /24 hours/);
  assert.equal(run({ newestMs: NOW - DAY_MS }).action, 'remove');
});

test('a link is kept', () => {
  const v = run({ isLink: true });
  assert.equal(v.action, 'keep');
  assert.match(v.reason, /link/);
});

test("another user's entry is kept", () => {
  const v = run({ uid: UID + 1 });
  assert.equal(v.action, 'keep');
  assert.match(v.reason, /another user/);
});

test('an entry a running program uses is kept', () => {
  const v = run({ inUse: true });
  assert.equal(v.action, 'keep');
  assert.match(v.reason, /in use/);
});

test('anything unreadable is kept, whichever fact is missing', () => {
  for (const key of ['isLink', 'uid', 'newestMs', 'inUse']) {
    const v = run({ [key]: null });
    assert.equal(v.action, 'keep', key);
    assert.match(v.reason, /could not be read/, key);
  }
});

test('the manifest list: name starts only', () => {
  assert.equal(manifestPrefixesProblem([]), null);
  assert.equal(manifestPrefixesProblem(['media-intake-', 'door', 'auto-merge-ledger-']), null);
  for (const bad of ['', 'a', '-x-', '1abc-', 'a b-', '../x-', 'x/y-', 3, null]) {
    assert.match(manifestPrefixesProblem([bad]) || '', /name start/, JSON.stringify(bad));
  }
  assert.match(manifestPrefixesProblem('door'), /list/);
});

test("Spirality's own list is sorted, has no duplicates and names no project but its own", () => {
  assert.deepEqual([...SPIRALITY_PREFIXES], [...new Set(SPIRALITY_PREFIXES)].sort());
  for (const s of SPIRALITY_PREFIXES) assert.equal(manifestPrefixesProblem([s.replace('*', 'x')]), null, s);
});

// The guard (SP-664): every folder name start Spirality's own code makes is on
// the list, so the sweep knows it and a new one cannot be forgotten.
function folderStartsMadeBy(source) {
  const found = [];
  const unresolved = [];
  const argsAt = (s, i) => {
    let depth = 0;
    for (let j = i; j < s.length; j += 1) {
      if (s[j] === '(') depth += 1;
      else if (s[j] === ')') { depth -= 1; if (!depth) return s.slice(i, j + 1); }
    }
    return s.slice(i, i + 300);
  };
  for (const m of source.matchAll(/mkdtemp(?:Sync)?\(/g)) {
    const a = argsAt(source, m.index + m[0].length - 1);
    const lits = [...a.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/gs)].map((x) => x[2].split('${')[0]);
    let start = lits.find((l) => /^[A-Za-z][A-Za-z0-9]*([._-][A-Za-z0-9]+)*[._-]$/.test(l));
    if (!start) {
      const id = /\b([A-Z_]*PREFIX)\b/.exec(a);
      const c = id && new RegExp(`${id[1]}\\s*=\\s*['"\`]([^'"\`$]*)`).exec(source);
      if (c) start = c[1];
    }
    if (start) found.push(start); else unresolved.push(a.replace(/\s+/g, ' ').slice(0, 80));
  }
  for (const m of source.matchAll(/mktemp\s+(?:-d\s+)?"\$\{TMPDIR:-\/tmp\}\/([A-Za-z][A-Za-z0-9-]*\.)XXXXXX"/g)) found.push(m[1]);
  return { found, unresolved };
}

function sourceFiles(root) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git', '.claude'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (/\.(m?js|cjs|sh)$/.test(e.name)) out.push(p);
    }
  };
  walk(root);
  return out;
}

test('the guard reads a source file and finds the name start of each folder it makes', () => {
  const r = folderStartsMadeBy("const a = fs.mkdtempSync(path.join(os.tmpdir(), 'zz-new-'));\nconst K = 'kk-';\nmkdtempSync(join(tmp, K_PREFIX));\nmkdtemp(`yy-${x}-`)");
  assert.deepEqual(r.found, ['zz-new-', 'yy-']);
  assert.equal(r.unresolved.length, 1);
});

test("every temporary folder name start Spirality's code makes is on the list", () => {
  const root = path.resolve(__dirname, '..');
  const missing = [];
  const unresolved = [];
  const listed = new Set(SPIRALITY_PREFIXES.map((s) => s.split('*')[0]));
  for (const file of sourceFiles(root)) {
    if (file === __filename) continue; // this file holds the guard's own sample text
    const { found, unresolved: bad } = folderStartsMadeBy(fs.readFileSync(file, 'utf8'));
    for (const start of found) if (!listed.has(start)) missing.push(`${path.relative(root, file)}: ${start}`);
    for (const a of bad) unresolved.push(`${path.relative(root, file)}: ${a}`);
  }
  assert.deepEqual(unresolved, [], 'a mkdtemp call whose name start the guard could not read: give it a string literal that ends in - or .');
  assert.deepEqual(missing, [], 'add each name start to SPIRALITY_PREFIXES in lib/tempLeftovers.js (keep it sorted)');
});

// The ticket rule for /private/tmp (SP-809).
const TICKETS = ['SP', 'UB', 'SC', 'NO'];
const tfacts = (over = {}) => facts({ name: 'sp775r2', isWorktree: false, mounted: false, ...over });
const trun = (over) => decide(tfacts(over), { starts: [], now: NOW, uid: UID, ticketPrefixes: TICKETS });

test('ticket rule: a day-old ticket-named entry goes, in any letter case, with or without the hyphen', () => {
  for (const name of ['sp775r2', 'SP-775', 'UB-44-preview', 'sc1179-srv5.log', 'no16-r2', 'Sp-9']) {
    const v = trun({ name });
    assert.equal(v.action, 'remove', name);
  }
  assert.equal(trun({ name: 'UB-44-preview' }).start, 'UB');
});

test('ticket rule: names that do not match are ignored, never kept or named', () => {
  for (const name of ['claude-502', 'cc-socks', 'com.apple.foo', 'sp-', 'sp', 'spx12', 'xsp12', 'zz99', 'sp_12']) {
    assert.equal(trun({ name }).action, 'ignore', name);
  }
  assert.equal(matchTicket('sp775r2', []), null);
});

test('ticket rule: changed an hour ago, in use, a link, a worktree, mounted or another user\'s stay', () => {
  assert.equal(trun({ newestMs: NOW - 3600 * 1000 }).reason, 'changed in the last 24 hours');
  assert.equal(trun({ inUse: true }).reason, 'is in use by a running program');
  assert.equal(trun({ isLink: true }).reason, 'is a link');
  assert.equal(trun({ isWorktree: true }).reason, 'is a git worktree');
  assert.equal(trun({ mounted: true }).reason, 'is mounted by a container');
  assert.equal(trun({ uid: UID + 1 }).reason, 'belongs to another user');
});

test('ticket rule: anything unread (worktrees, Docker, lsof) is kept', () => {
  for (const over of [{ isWorktree: null }, { mounted: null }, { inUse: null }, { newestMs: null }]) {
    const v = trun(over);
    assert.equal(v.action, 'keep');
    assert.equal(v.reason, 'could not be read');
  }
});

test('ticket prefixes: only letters and digits, a letter first; longest first', () => {
  assert.deepEqual(ticketPrefixes(['SP', 'S', 'x-y', '9A', 7, 'SP', 'WCX']), ['WCX', 'SP', 'S']);
});
