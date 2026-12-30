// The rulebook catch-up check (scripts/rulebook_tickets.mjs, SP-870), run against a
// stand-in GitHub and a stand-in door: no network, no tracker. Every name, value and
// message here is made up; no real rulebook text is kept in this repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from './rulebook_tickets.mjs';

const OLD = 'a'.repeat(40);
const MID = 'b'.repeat(40);
const NEW = 'c'.repeat(40);
const RB = { name: 'Made Up UX', repo: 'acme/made-up-ux', files: ['css/tokens.css', 'docs/RULES.md'] };
const NOW = new Date('2026-12-30T20:00:00Z');
const css = (a, b) => `:root {\n  /* GROUP: shared. Sizes. */\n  --gap: ${a};\n  /* GROUP: look. Colours. */\n  --ink: ${b};\n}\n`;

/**
 * A world: a rulebook repository (commits, comparisons, stylesheet text at each commit) and a tracker.
 * `compares` maps "from...to" to { status, files, commits }; anything else is unknown to GitHub.
 */
function world({ newest = NEW, compares = {}, sheets = {}, byPath = {}, tickets = [], failHead = false, failTickets = false, failCreate = false, failComment = false, lost = false } = {}) {
  const w = { writes: [], said: [], complained: [], stamp: null, tickets: tickets.map((t) => ({ name: 'Catch this project up with Made Up UX changes', ...t, text: t.unfiled ? t.text : `${t.text}\nFiled by: rulebook check` })), nextId: 100, ghCalls: [] };
  w.gh = (args) => {
    w.ghCalls.push(args.join(' '));
    const path = args.find((a) => a.startsWith('repos/')) || '';
    if (failHead) return { ok: false, stdout: '', stderr: 'gh: could not reach api.github.com' };
    if (path.endsWith('/commits/main')) return { ok: true, stdout: `${newest}\n`, stderr: '' };
    const cmp = /\/compare\/(\w+\.\.\.\w+)$/.exec(path)?.[1];
    if (cmp) return compares[cmp] ? { ok: true, stdout: JSON.stringify(compares[cmp]), stderr: '' } : { ok: false, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
    const raw = /contents\/(.+)\?ref=(\w+)$/.exec(path);
    if (raw) { const t = sheets[`${raw[2]}:${decodeURIComponent(raw[1])}`]; return t == null ? { ok: false, stdout: '', stderr: 'gh: Not Found' } : { ok: true, stdout: t, stderr: '' }; }
    const list = /commits\?path=([^&]+)&/.exec(path);
    if (list) return { ok: true, stdout: JSON.stringify(byPath[decodeURIComponent(list[1])] || []), stderr: '' };
    return { ok: false, stdout: '', stderr: 'unexpected gh call' };
  };
  w.door = (args, { input } = {}) => {
    const [cmd] = args;
    const out = (stdout = '', status = 0, stderr = '') => ({ status, stdout, stderr });
    if (cmd === 'tickets') return failTickets ? out('', 1, 'tracker down') : out(JSON.stringify(w.tickets.map((t) => ({ id: t.id, status: t.status, outcome: t.outcome ?? null, name: t.name, tags: t.tags || ['rulebook'] }))));
    if (cmd === 'get') { const t = w.tickets.find((x) => x.id === args[2]); return out(`Task ${t.id}\n${t.text}`); }
    if (cmd === 'comments') { const t = w.tickets.find((x) => x.id === args[2]); return out(t.comments || ''); }
    if (cmd === 'task') {
      if (failCreate) return out('', 1, 'create refused');
      const id = `SP-${w.nextId++}`;
      w.writes.push(['task', args[args.indexOf('--name') + 1], args[args.indexOf('--status') + 1], args[args.indexOf('--tags') + 1], args[args.indexOf('--type') + 1], args[args.indexOf('--started-by') + 1], input]);
      w.tickets.push({ id, name: args[args.indexOf('--name') + 1], status: 'queued', text: lost ? 'empty' : input, comments: '' });
      return out(`\nCreated task ${id}\n`);
    }
    if (cmd === 'comment') {
      if (failComment) return out('', 1, 'comment refused');
      const t = w.tickets.find((x) => x.id === args[2]);
      w.writes.push(['comment', t.id, input]);
      if (!lost) t.comments = `${t.comments || ''}${input}\n`;
      return out();
    }
    return out('', 1, 'unexpected door call');
  };
  return w;
}

function run(w, opts = {}) {
  return check({ repo: 'acme/app', rulebook: RB, recorded: OLD, stampFile: '/stamp', now: NOW, gh: w.gh, door: w.door, read: () => { if (w.stamp == null) throw new Error('none'); return w.stamp; }, write: (f, text) => { w.stamp = text; }, say: (l) => w.said.push(l), complain: (l) => w.complained.push(l), ...opts });
}

const BEHIND = {
  compares: {
    [`${OLD}...${NEW}`]: {
      status: 'ahead',
      files: [{ filename: 'css/tokens.css', status: 'modified' }, { filename: 'README.md', status: 'modified' }],
      commits: [{ sha: MID, commit: { message: 'Tighten the gap\n\nbody' } }, { sha: NEW, commit: { message: 'Darken the ink' } }],
    },
  },
  sheets: { [`${OLD}:css/tokens.css`]: css('1rem', '#aaaaaa'), [`${NEW}:css/tokens.css`]: css('1.5rem', '#222222') },
  byPath: { 'css/tokens.css': [{ sha: NEW, commit: { message: 'Darken the ink' } }, { sha: MID, commit: { message: 'Tighten the gap' } }, { sha: 'f'.repeat(40), commit: { message: 'older than the recorded commit' } }] },
};

test('a project behind by one rulebook change files exactly one ticket, naming both commits and the values; again files none', () => {
  const w = world(BEHIND);
  const r = run(w);
  assert.equal(r.code, 0);
  const tasks = w.writes.filter((x) => x[0] === 'task');
  assert.equal(tasks.length, 1);
  const [, name, status, tags, type, by, body] = tasks[0];
  assert.equal(name, 'Catch this project up with Made Up UX changes');
  assert.deepEqual([status, tags, type, by], ['Queued', 'rulebook', 'ux', 'agent']);
  assert.ok(body.includes(OLD) && body.includes(NEW));
  assert.ok(body.includes(`https://github.com/acme/made-up-ux/compare/${OLD}...${NEW}`));
  assert.match(body, /Changed `--gap`: `1rem` to `1\.5rem`/);
  assert.match(body, /Changed `--ink`: `#aaaaaa` to `#222222`/);
  assert.ok(body.indexOf('Shared values') < body.indexOf('Look values'), 'shared values are listed apart from look values, shared first');
  assert.match(body, /- Darken the ink \(ccccccc\)/);
  assert.match(body, /- Tighten the gap \(bbbbbbb\)/);
  assert.doesNotMatch(body, /older than the recorded commit/);
  assert.match(body, /does not copy the value/);
  assert.match(body, /Exceptions the project has already recorded stay as they are/);
  assert.match(body, new RegExp(`rulebookCommit names the new commit \\(${NEW}\\)`));
  assert.ok(w.stamp, 'this hour is marked done');
  const again = run(w, { force: true });
  assert.equal(again.code, 0);
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 1);
  assert.ok(w.said.some((l) => /left as it is/.test(l)));
});

test('a dry run writes nothing, not even the done mark', () => {
  const w = world(BEHIND);
  const r = run(w, { dryRun: true });
  assert.equal(r.code, 0);
  assert.equal(w.writes.length, 0);
  assert.equal(w.stamp, null);
  assert.ok(w.said.some((l) => /would file "Catch this project up with Made Up UX changes" in Queued/.test(l)));
});

test('a check done within the hour does nothing and reads nothing', () => {
  const w = world(BEHIND);
  w.stamp = new Date(NOW.getTime() - 30 * 60 * 1000).toISOString();
  const r = run(w);
  assert.equal(r.code, 0);
  assert.equal(w.ghCalls.length, 0);
  assert.ok(w.said.some((l) => /already done/.test(l)));
});

test('only other files changed (settings, work log, README): nothing is filed, and it says up to date', () => {
  const w = world({ compares: { [`${OLD}...${NEW}`]: { status: 'ahead', files: [{ filename: 'README.md', status: 'modified' }, { filename: '.github/workflows/x.yml', status: 'added' }, { filename: 'docs/work-log/a.md', status: 'added' }], commits: [{ sha: NEW, commit: { message: 'Housekeeping' } }] } } });
  const r = run(w);
  assert.equal(r.code, 0);
  assert.equal(w.writes.length, 0);
  assert.ok(w.said.some((l) => /up to date/.test(l)));
});

test('the rulebook text file alone changing also counts, listed as a merged change with no value changes', () => {
  const w = world({
    compares: { [`${OLD}...${NEW}`]: { status: 'ahead', files: [{ filename: 'docs/RULES.md', status: 'modified' }], commits: [{ sha: NEW, commit: { message: 'Clarify rule 4.2' } }] } },
    byPath: { 'docs/RULES.md': [{ sha: NEW, commit: { message: 'Clarify rule 4.2' } }] },
  });
  assert.equal(run(w).code, 0);
  const body = w.writes.find((x) => x[0] === 'task')[6];
  assert.match(body, /No shared or look value was added, changed or removed/);
  assert.match(body, /- Clarify rule 4\.2 \(ccccccc\)/);
});

test('a value added and one removed are listed with their group', () => {
  const w = world({
    ...BEHIND,
    sheets: { [`${OLD}:css/tokens.css`]: `:root {\n  /* GROUP: shared. */\n  --gone: 1px;\n}\n`, [`${NEW}:css/tokens.css`]: `:root {\n  /* GROUP: look. */\n  --fresh: #123456;\n}\n` },
  });
  run(w);
  const body = w.writes.find((x) => x[0] === 'task')[6];
  assert.match(body, /Removed `--gone`: `1px`/);
  assert.match(body, /Added `--fresh`: `#123456`/);
});

test('a further change while a ticket is open adds one comment, no second ticket, and no repeat', () => {
  const w = world({
    ...BEHIND,
    newest: NEW,
    compares: {
      [`${OLD}...${NEW}`]: BEHIND.compares[`${OLD}...${NEW}`],
      [`${MID}...${NEW}`]: { status: 'ahead', files: [{ filename: 'css/tokens.css', status: 'modified' }], commits: [{ sha: NEW, commit: { message: 'Darken the ink' } }] },
    },
    sheets: { ...BEHIND.sheets, [`${MID}:css/tokens.css`]: css('1.5rem', '#aaaaaa') },
    tickets: [{ id: 'SP-7', status: 'queued', text: `Brief\nRulebook commit: ${MID}\n`, comments: '' }],
  });
  const r = run(w);
  assert.equal(r.code, 0);
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 0);
  const comments = w.writes.filter((x) => x[0] === 'comment');
  assert.equal(comments.length, 1);
  assert.match(comments[0][2], new RegExp(`Rulebook commit: ${NEW}`));
  assert.match(comments[0][2], /Changed `--ink`: `#aaaaaa` to `#222222`/);
  const again = run(w, { force: true });
  assert.equal(again.code, 0);
  assert.equal(w.writes.filter((x) => x[0] === 'comment').length, 1, 'the next check adds no second comment');
});

test('an open ticket that already covers the newest commit is left alone', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'building', text: `Rulebook commit: ${NEW}\n`, comments: '' }] });
  assert.equal(run(w).code, 0);
  assert.equal(w.writes.length, 0);
});

for (const status of ['needs your input', 'ready to launch']) {
  test(`a ticket in ${status} is left alone, even with a newer change`, () => {
    const w = world({
      ...BEHIND,
      compares: { ...BEHIND.compares, [`${MID}...${NEW}`]: { status: 'ahead', files: [{ filename: 'css/tokens.css', status: 'modified' }], commits: [] } },
      tickets: [{ id: 'SP-7', status, text: `Rulebook commit: ${MID}\n`, comments: '' }],
    });
    const r = run(w);
    assert.equal(r.code, 0);
    assert.equal(w.writes.length, 0);
    assert.ok(w.said.some((l) => /SP-7 left as it is/.test(l)));
  });
}

test('closed as done but the project is still behind: an alarm, nothing filed', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: 'done', text: `Rulebook commit: ${NEW}\n`, comments: '' }] });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.equal(w.writes.length, 0);
  assert.match(w.complained[0], /rulebook-tickets FAILED: ticket SP-7 was closed as done but this project's rulebookCommit \(aaaaaaa\) is still behind/);
  assert.equal(w.stamp, null);
});

test('closed as won\'t do: quiet until the rulebook changes again, then one new ticket', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: 'wont-do', text: `Rulebook commit: ${NEW}\n`, comments: '' }] });
  assert.equal(run(w).code, 0);
  assert.equal(w.writes.length, 0);
  assert.ok(w.said.some((l) => /won't do/.test(l)));
  // The rulebook moves on: the newest commit is now a later one that changed a named file.
  const LATER = 'd'.repeat(40);
  const w2 = world({
    ...BEHIND, newest: LATER,
    compares: {
      [`${OLD}...${LATER}`]: { ...BEHIND.compares[`${OLD}...${NEW}`], commits: [...BEHIND.compares[`${OLD}...${NEW}`].commits, { sha: LATER, commit: { message: 'More' } }] },
      [`${NEW}...${LATER}`]: { status: 'ahead', files: [{ filename: 'css/tokens.css', status: 'modified' }], commits: [{ sha: LATER, commit: { message: 'More' } }] },
    },
    sheets: { [`${OLD}:css/tokens.css`]: css('1rem', '#aaaaaa'), [`${LATER}:css/tokens.css`]: css('2rem', '#222222') },
    tickets: [{ id: 'SP-7', status: 'live', outcome: 'wont-do', text: `Rulebook commit: ${NEW}\n`, comments: '' }],
  });
  assert.equal(run(w2).code, 0);
  assert.equal(w2.writes.filter((x) => x[0] === 'task').length, 1);
});

test('no version recorded: one ticket asking the project to record one; a second check files none', () => {
  const w = world({ tickets: [] });
  const r = run(w, { recorded: null });
  assert.equal(r.code, 0);
  const tasks = w.writes.filter((x) => x[0] === 'task');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0][1], 'Record which Made Up UX version this project follows');
  assert.match(tasks[0][6], /set rulebookCommit in spirality\.project\.json to it, or to "none"/);
  run(w, { recorded: null, force: true });
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 1);
});

test('"none" files nothing and reads nothing; neither does the rulebook\'s own repository', () => {
  const w = world(BEHIND);
  assert.equal(run(w, { recorded: 'none' }).code, 0);
  assert.equal(run(w, { repo: 'ACME/made-up-ux' }).code, 0);
  assert.equal(w.writes.length, 0);
  assert.equal(w.ghCalls.length, 0);
  assert.ok(w.said.some((l) => /records "none"/.test(l)) && w.said.some((l) => /own repository/.test(l)));
});

test('no sharedRulebook setting: one line, nothing done', () => {
  const w = world(BEHIND);
  assert.equal(run(w, { rulebook: null }).code, 0);
  assert.equal(w.ghCalls.length, 0);
  assert.match(w.said[0], /names no sharedRulebook/);
});

test('a failed GitHub read prints FAILED, exits non-zero, files nothing and never says up to date', () => {
  const w = world({ failHead: true });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.match(w.complained[0], /^rulebook-tickets FAILED: the rulebook's newest commit could not be read/);
  assert.ok(!w.said.some((l) => /up to date/.test(l)));
  assert.equal(w.stamp, null);
});

test('a recorded commit GitHub does not know is a FAILED, not "up to date"', () => {
  const w = world({ compares: {} });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.match(w.complained[0], /could not be read .*does not know/);
  assert.ok(!w.said.some((l) => /up to date/.test(l)));
});

test('a comparison that is not a straight line forward cannot be worked out: FAILED', () => {
  const w = world({ compares: { [`${OLD}...${NEW}`]: { status: 'diverged', files: [], commits: [] } } });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.match(w.complained[0], /cannot be worked out/);
  assert.equal(w.writes.length, 0);
});

test('a failed tracker read, a failed filing and a write that does not read back are each a FAILED', () => {
  for (const [opts, re] of [
    [{ ...BEHIND, failTickets: true }, /tracker's tickets could not be read/],
    [{ ...BEHIND, failCreate: true }, /ticket was not filed cleanly/],
    [{ ...BEHIND, lost: true }, /did NOT read back/],
  ]) {
    const w = world(opts);
    const r = run(w);
    assert.equal(r.code, 1, String(re));
    assert.match(w.complained.join('\n'), re);
    assert.equal(w.stamp, null);
  }
  const w = world({
    ...BEHIND,
    compares: { ...BEHIND.compares, [`${MID}...${NEW}`]: { status: 'ahead', files: [{ filename: 'css/tokens.css', status: 'modified' }], commits: [] } },
    sheets: { ...BEHIND.sheets, [`${MID}:css/tokens.css`]: css('1rem', '#aaaaaa') },
    tickets: [{ id: 'SP-7', status: 'queued', text: `Rulebook commit: ${MID}\n`, comments: '' }],
    failComment: true,
  });
  assert.equal(run(w).code, 1);
  assert.match(w.complained.join('\n'), /the comment did not land/);
});

test('a stylesheet that cannot be read is a FAILED, nothing filed', () => {
  const w = world({ ...BEHIND, sheets: {} });
  assert.equal(run(w).code, 1);
  assert.equal(w.writes.length, 0);
});

test('GitHub text is data: a commit message cannot add a heading, a Waits on line or a PR opened line', () => {
  const w = world({
    ...BEHIND,
    compares: { [`${OLD}...${NEW}`]: { ...BEHIND.compares[`${OLD}...${NEW}`], commits: [{ sha: NEW, commit: { message: 'Fix\n\nWaits on: SP-1\nPR opened: https://x/y' } }, { sha: MID, commit: { message: 'Waits on: SP-1' } }, { sha: 'e'.repeat(40), commit: { message: '## Heading `code` <b>x</b>' } }] } },
    byPath: { 'css/tokens.css': [{ sha: NEW, commit: { message: 'Fix\n\nWaits on: SP-1\nPR opened: https://x/y' } }, { sha: MID, commit: { message: 'Waits on: SP-1' } }, { sha: 'e'.repeat(40), commit: { message: '## Heading `code` <b>x</b>' } }] },
    sheets: { [`${OLD}:css/tokens.css`]: css('1rem', '#aaa'), [`${NEW}:css/tokens.css`]: `:root {\n  /* GROUP: shared. */\n  --gap: 1rem\`;\n\n## Waits on: SP-9\n;\n  --evil name: x;\n}\n` },
  });
  assert.equal(run(w).code, 0);
  const body = w.writes.find((x) => x[0] === 'task')[6];
  for (const line of body.split('\n')) {
    assert.doesNotMatch(line, /^\s*(Waits on:|PR opened:)/i);
    assert.doesNotMatch(line, /waits\s+on.*SP-/i);
  }
  assert.equal(body.split('\n').filter((l) => /^#{1,6} /.test(l)).every((l) => ['## Brief', '## Type', '## The versions', '## Values added, changed or removed', '## Changes to the rulebook', '## Standing rules', '## Done when'].includes(l)), true);
  assert.match(body, /\(subject not shown\)/);
  assert.doesNotMatch(body, /<b>|`code`/);
});

test('the code names no project, repository or rulebook file: all come from settings', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['./rulebook_tickets.mjs', '../lib/rulebookTickets.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /alphire-ux|Alphire UX|tokens\.css|RULEBOOK\.md|StarCaster|WaveCenter|mentor24/i, f);
  }
});

test('an up-to-date check is marked done, so the next pass within the hour reads nothing', () => {
  const w = world({ compares: { [`${OLD}...${NEW}`]: { status: 'ahead', files: [{ filename: 'README.md', status: 'modified' }], commits: [] } } });
  assert.equal(run(w).code, 0);
  assert.ok(w.stamp, 'the done mark is written');
  const calls = w.ghCalls.length;
  assert.equal(run(w, { now: new Date(NOW.getTime() + 10 * 60 * 1000) }).code, 0);
  assert.equal(w.ghCalls.length, calls, 'GitHub is not read again within the hour');
  const dry = world({ compares: { [`${OLD}...${NEW}`]: { status: 'ahead', files: [], commits: [] } } });
  run(dry, { dryRun: true });
  assert.equal(dry.stamp, null, 'a dry run never marks');
});

test('closed as done, but the project\'s main already records a newer commit: no alarm', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: 'done', text: `Rulebook commit: ${NEW}\n`, comments: '' }] });
  const r = run(w, { recordedNow: () => NEW });
  assert.equal(r.code, 0);
  assert.equal(w.complained.length, 0);
  assert.ok(w.said.some((l) => /no alarm/.test(l)));
  const still = run(world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: 'done', text: `Rulebook commit: ${NEW}\n`, comments: '' }] }), { recordedNow: () => OLD });
  assert.equal(still.code, 1);
});

test('a ticket closed with no outcome (a normal merge) alarms; a duplicate is not filed behind it', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: null, text: `Rulebook commit: ${NEW}\n`, comments: '' }] });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.equal(w.writes.length, 0);
});

test('filing asks the project\'s current main first: a different commit there files nothing', () => {
  const w = world(BEHIND);
  const r = run(w, { recordedNow: () => NEW });
  assert.equal(r.code, 0);
  assert.equal(w.writes.length, 0);
  assert.ok(w.said.some((l) => /nothing filed/.test(l)));
  const same = world(BEHIND);
  run(same, { recordedNow: () => OLD });
  assert.equal(same.writes.filter((x) => x[0] === 'task').length, 1);
});

test('a commit named by a middle comment: the next ticket is filed, no alarm', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: 'done', text: `Rulebook commit: ${'e'.repeat(40)}\n`, comments: `Rulebook commit: ${OLD}\nRulebook commit: ${NEW}\n` }],
    compares: { ...BEHIND.compares } });
  const r = run(w);
  assert.equal(r.code, 0);
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 1);
});

test('an open ticket merely tagged rulebook, not ours by name: left alone, nothing filed, nothing commented', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', name: 'Some other work', status: 'queued', unfiled: true, text: 'Some other work', comments: '' }] });
  assert.equal(run(w).code, 0);
  assert.equal(w.writes.length, 0);
  assert.ok(w.said.some((l) => /SP-7/.test(l) && /rulebook/.test(l) && /nothing is filed/.test(l)));
});

test('a filing that saved with no text (so no filing line) blocks a second one: four passes, one ticket', () => {
  const w = world({ ...BEHIND, lost: true });
  for (let i = 0; i < 4; i += 1) { w.stamp = null; run(w); }
  assert.equal(w.tickets.length, 1, 'one ticket, not four');
});

test('a stranger\'s newer closed ticket does not hide our closed won\'t-do one', () => {
  const w = world({ ...BEHIND, tickets: [
    { id: 'SP-7', status: 'live', outcome: 'wont-do', text: `Rulebook commit: ${NEW}\n`, comments: '' },
    { id: 'SP-9', status: 'live', outcome: 'done', unfiled: true, text: 'Unrelated', comments: '' },
  ] });
  const r = run(w);
  assert.equal(r.code, 0);
  assert.equal(w.writes.length, 0, 'quiet until the rulebook changes again');
});

test('a failed read of the project\'s main files nothing and says FAILED; no commit recorded there is a different case', () => {
  const w = world(BEHIND);
  const r = run(w, { recordedNow: () => { throw new Error('git fetch failed'); } });
  assert.equal(r.code, 1);
  assert.equal(w.writes.length, 0);
  assert.ok(w.complained.some((l) => /FAILED/.test(l) && /could not be read/.test(l)));
  const al = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: 'done', text: `Rulebook commit: ${NEW}\n`, comments: '' }] });
  const r2 = run(al, { recordedNow: () => { throw new Error('git show failed'); } });
  assert.equal(r2.code, 1);
  assert.ok(al.complained.some((l) => /could not be read/.test(l)));
  const none = world(BEHIND);
  run(none, { recordedNow: () => null });
  assert.equal(none.writes.filter((x) => x[0] === 'task').length, 0, 'main records nothing while the checkout records a commit: nothing filed');
});

test('the alarm names the rulebook tag', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: 'done', text: `Rulebook commit: ${NEW}\n`, comments: '' }] });
  run(w);
  assert.ok(w.complained.some((l) => /tagged `rulebook`/.test(l)));
});

test('an open ticket with no readable commit line gets one comment from the recorded commit, never "covered"', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'queued', text: 'Brief with no commit line', comments: '' }] });
  const r = run(w);
  assert.equal(r.code, 0);
  const comments = w.writes.filter((x) => x[0] === 'comment');
  assert.equal(comments.length, 1);
  assert.match(comments[0][2], new RegExp(`Rulebook commit: ${NEW}`));
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 0);
  assert.equal(run(world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'queued', text: 'no line', comments: '' }] }), { recorded: null }).code, 1);
});

test('a ticket closed as Duplicate is passed over: the project gets a new ticket', () => {
  const w = world({ ...BEHIND, tickets: [{ id: 'SP-7', status: 'live', outcome: 'duplicate', text: `Rulebook commit: ${NEW}\n`, comments: '' }] });
  assert.equal(run(w).code, 0);
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 1);
});

test('closed as done where later comments moved the covered commit: the next ticket is filed, no alarm', () => {
  const LATER = 'd'.repeat(40);
  const w = world({
    ...BEHIND, newest: LATER,
    compares: {
      [`${OLD}...${LATER}`]: BEHIND.compares[`${OLD}...${NEW}`],
      [`${NEW}...${LATER}`]: { status: 'ahead', files: [{ filename: 'css/tokens.css', status: 'modified' }], commits: [] },
    },
    sheets: { [`${OLD}:css/tokens.css`]: css('1rem', '#aaaaaa'), [`${LATER}:css/tokens.css`]: css('2rem', '#222222') },
    tickets: [{ id: 'SP-7', status: 'live', outcome: 'done', text: `Rulebook commit: ${OLD}\n`, comments: `Rulebook commit: ${NEW}\n` }],
  });
  const r = run(w);
  assert.equal(r.code, 0);
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 1);
});

test('only the open ticket and the newest decided closed one are read: an old closed one GitHub forgot cannot block', () => {
  const w = world({
    ...BEHIND,
    tickets: [
      { id: 'SP-3', status: 'live', outcome: 'done', text: `Rulebook commit: ${'e'.repeat(40)}\n`, comments: '' },
      { id: 'SP-7', status: 'live', outcome: 'wont-do', text: `Rulebook commit: ${NEW}\n`, comments: '' },
    ],
  });
  assert.equal(run(w).code, 0);
  assert.ok(!w.ghCalls.some((c) => c.includes('e'.repeat(7))));
});

test('a comparison listing 300 files is FAILED, never "up to date"', () => {
  const files = Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}.txt`, status: 'modified' }));
  const w = world({ compares: { [`${OLD}...${NEW}`]: { status: 'ahead', files, commits: [] } } });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.ok(!w.said.some((l) => /up to date/.test(l)));
  assert.equal(w.stamp, null);
});

test('a named file renamed in the rulebook is still seen, read under both names', () => {
  const w = world({
    compares: { [`${OLD}...${NEW}`]: { status: 'ahead', files: [{ filename: 'css/new.css', status: 'renamed', previous_filename: 'css/tokens.css' }], commits: [{ sha: NEW, commit: { message: 'Move it' } }] } },
    sheets: { [`${OLD}:css/tokens.css`]: css('1rem', '#aaaaaa'), [`${NEW}:css/new.css`]: css('2rem', '#aaaaaa') },
    byPath: { 'css/new.css': [{ sha: NEW, commit: { message: 'Move it' } }] },
  });
  assert.equal(run(w).code, 0);
  const t = w.writes.find((x) => x[0] === 'task');
  assert.ok(t, 'a ticket is filed');
  assert.match(t[6], /Changed `--gap`: `1rem` to `2rem`/);
});

test('a commit subject naming a .sql file is hidden in the ticket', () => {
  const w = world({ ...BEHIND, byPath: { 'css/tokens.css': [{ sha: NEW, commit: { message: 'Apply tweak.sql now' } }] } });
  run(w);
  const t = w.writes.find((x) => x[0] === 'task');
  assert.ok(!/\.sql/.test(t[6]));
});
