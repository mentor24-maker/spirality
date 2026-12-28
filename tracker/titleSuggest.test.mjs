import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claudeTokenFromDoppler, claudeArgs, claudeCommandOf, claudeEnv, hideToken, MAX_TITLE_LENGTH, readTitles, wordCount, SKILL_FILE, skillPrompt, suggestInput, titlesPrompt, TITLE_RULE_FILE, suggestTitles, TitleSuggestError,
} from './titleSuggest.mjs';
import { parseSkill } from './commands.mjs';

const FIVE = ['Add a title suggester to the Add Task box', 'Suggest five titles from a description', 'Offer title choices when adding a task', 'Let the tracker suggest task titles', 'Show suggested titles on the Add Task box'];

/**
 * A stand-in `claude` in a fresh folder: it saves its arguments and what it
 * read on standard input next to itself, then runs `body` (plain Node, with
 * `input` holding what it read). Answers `{ command, seen, cleanup }`.
 */
function stubClaude(body) {
  const dir = mkdtempSync(join(tmpdir(), 'stub-claude-'));
  const command = join(dir, 'claude');
  writeFileSync(command, `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }));
  ${body}
});
`);
  chmodSync(command, 0o755);
  return {
    command,
    seen: () => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('readTitles takes five lines and strips numbering, bullets and quotes', () => {
  assert.deepEqual(readTitles(FIVE.join('\n')), FIVE);
  const messy = `1. ${FIVE[0]}\n2) "${FIVE[1]}"\n- ${FIVE[2]}\n\n* **${FIVE[3]}**\n  • ${FIVE[4]}  \n`;
  assert.deepEqual(readTitles(messy), FIVE);
  assert.deepEqual(readTitles(FIVE.join('\r\n')), FIVE, 'Windows line ends read the same');
});

test('readTitles refuses anything but five different usable titles, never a short list', () => {
  const bad = (text, why) => assert.throws(() => readTitles(text), (err) => err instanceof TitleSuggestError && err.code === 'bad-answer' && why.test(err.message));
  bad('', /0 different titles, not 5/);
  bad(FIVE.slice(0, 3).join('\n'), /3 different titles/);
  bad([...FIVE, ...FIVE.map((t) => `${t} again`), 'One more title for the box here'].join('\n'), /11 different titles/);
  bad([...FIVE.slice(0, 4), FIVE[0].toUpperCase()].join('\n'), /4 different titles/, 'a repeat, ignoring case, is dropped before counting');
  bad([...FIVE.slice(0, 4), `Add ${'a very '.repeat(20)}long title`].join('\n'), new RegExp(`under ${MAX_TITLE_LENGTH}`));
  bad(null, /0 different/);
});

test('SP-651: readTitles keeps the first five of up to eight that run 5 to 10 words', () => {
  const eleven = 'Make the search box easier to find on the filter bar';
  assert.equal(wordCount(eleven), 11);
  const out = readTitles([eleven, ...FIVE, 'Move search', 'Put the search box next to the filters'].join('\n'));
  assert.deepEqual(out, FIVE, 'the 11-word and the 2-word title are dropped');
  assert.deepEqual(readTitles(['Here are five titles:', ...FIVE].join('\n')), FIVE, 'a 4-word lead-in is dropped');
  const few = readTitles([eleven, ...FIVE.slice(0, 4), 'Move search'].join('\n'));
  assert.equal(few.length, 5, 'fewer than five fit: filled from the closest, never short');
  assert.ok(few.includes(eleven) && !few.includes('Move search'));
});

test('the run gets the skill as its prompt and no tools; the words go only on standard input', () => {
  const prompt = skillPrompt();
  assert.ok(prompt.startsWith('# Suggest five titles'), 'the steps below the front matter');
  assert.ok(!prompt.includes('summary:'), 'the front matter is not part of the prompt');
  assert.deepEqual(claudeArgs('P'), ['-p', 'P', '--tools', '', '--no-session-persistence', '--output-format', 'text']);
  assert.equal(suggestInput({ description: '  Fix the box  ' }), 'Description: Fix the box\n');
  assert.equal(suggestInput({ description: 'Fix the box', title: ' Box fix ' }), 'Description: Fix the box\nTitle: Box fix\n');
  assert.equal(suggestInput({ description: 'Fix the box', title: '   ' }), 'Description: Fix the box\n', 'a blank title is no title');
});

test('the skill file has the Docs page\'s front matter and asks for five verb-first titles', () => {
  const skill = parseSkill(readFileSync(SKILL_FILE, 'utf8'));
  assert.equal(skill.name, 'suggest-titles');
  assert.ok(skill.summary && skill.about && skill.description);
  assert.match(skill.steps, /eight/i);
  assert.match(skill.steps, /task-title rule/);
});

test('claudeCommandOf reads TRACKER_CLAUDE, else claude on the PATH', () => {
  assert.equal(claudeCommandOf({}), 'claude');
  assert.equal(claudeCommandOf({ TRACKER_CLAUDE: '  ' }), 'claude');
  assert.equal(claudeCommandOf({ TRACKER_CLAUDE: '/opt/bin/claude' }), '/opt/bin/claude');
});

test('suggestTitles answers a stub\'s five titles; the description never reaches its arguments', async () => {
  const stub = stubClaude(`process.stdout.write(${JSON.stringify(FIVE.map((t, i) => `${i + 1}. ${t}`).join('\n'))});`);
  try {
    const secret = 'Description words: zebra-quartz-41';
    assert.deepEqual(await suggestTitles({ description: secret, title: 'My own title' }, { command: stub.command }), FIVE);
    const seen = stub.seen();
    assert.equal(seen.input, `Description: ${secret}\nTitle: My own title\n`);
    assert.ok(!seen.args.some((a) => a.includes('zebra-quartz') || a.includes('My own title')), `arguments: ${JSON.stringify(seen.args)}`);
    assert.deepEqual(seen.args.slice(2), ['--tools', '', '--no-session-persistence', '--output-format', 'text']);
    assert.ok(!seen.cwd.startsWith(process.cwd()), 'it runs outside this checkout, so no project rules reach it');
  } finally { stub.cleanup(); }
});

test('suggestTitles: a short answer, a failed run, no command and a hang each fail with their own code', async () => {
  const code = async (stub, expected, opts = {}) => {
    await assert.rejects(suggestTitles({ description: 'Fix the box' }, { command: stub.command ?? stub, ...opts }),
      (err) => err instanceof TitleSuggestError && err.code === expected);
  };
  const three = stubClaude(`process.stdout.write('one\\ntwo\\nthree\\n');`);
  const empty = stubClaude('');
  const broken = stubClaude(`process.stderr.write('not signed in\\n'); process.exit(1);`);
  const hang = stubClaude('setInterval(() => {}, 1000);');
  try {
    await code(three, 'bad-answer');
    await code(empty, 'bad-answer');
    await code(broken, 'failed');
    await code(join(tmpdir(), 'no-such-dir-sp245', 'claude'), 'no-claude');
    const started = Date.now();
    await code(hang, 'too-slow', { timeoutMs: 300 });
    assert.ok(Date.now() - started < 3000, 'stopped at the limit, not left running');
  } finally {
    for (const s of [three, empty, broken, hang]) s.cleanup();
  }
  await assert.rejects(suggestTitles({ description: '   ' }, { command: '/bin/echo' }), (err) => err.code === 'no-description');
});

test('with no token the run spawns exactly as before; with one, only its environment gains CLAUDE_CODE_OAUTH_TOKEN', async () => {
  const seen = [];
  const fake = (command, args, options) => {
    seen.push(options);
    throw Object.assign(new Error('stop here'), { code: 'ENOENT' });
  };
  await assert.rejects(suggestTitles({ description: 'x' }, { run: fake }), TitleSuggestError);
  assert.deepEqual(Object.keys(seen[0]).sort(), ['cwd', 'stdio'], 'no env given: the child inherits the server\'s, as it always did');
  await assert.rejects(suggestTitles({ description: 'x' }, { run: fake, token: 'tok-123' }), TitleSuggestError);
  assert.equal(seen[1].env.CLAUDE_CODE_OAUTH_TOKEN, 'tok-123');
  assert.equal(seen[1].env.PATH, process.env.PATH, 'the rest of the environment is kept');
  assert.equal(claudeEnv(null, { A: '1' }).CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(hideToken('a tok-123 b tok-123', 'tok-123'), 'a [token] b [token]');
  assert.equal(hideToken('unchanged', null), 'unchanged');
});

test('claudeTokenFromDoppler skips an account the lanes found out of quota, and says so (SP-645)', async () => {
  const now = Date.parse('2026-12-18T20:00:00Z');
  const hour = 3600_000;
  const held = {
    CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'tok-a', CLAUDE_CODE_OAUTH_TOKEN_BETA: 'tok-b', CLAUDE_CODE_OAUTH_TOKEN: 'tok-plain',
  };
  const run = async (cmd, args) => {
    if (args[0] === 'secrets' && args[1] === '--only-names') return { stdout: JSON.stringify(Object.fromEntries(Object.keys(held).map((k) => [k, {}]))) };
    const key = args[2];
    if (!(key in held)) throw Object.assign(new Error('x'), { stderr: `Could not find requested secret: ${key}` });
    return { stdout: `${held[key]}\n` };
  };
  const record = (out, extra = {}) => JSON.stringify({ out, inUse: 'alpha', switchSeen: 'alpha', ...extra });
  const ask = (text, over = {}) => claudeTokenFromDoppler({ project: 'p', config: 'c', run, recordFile: 'rec', readRecord: () => text, now: () => now, ...over });

  // alpha out for an hour, beta stored: beta's token, and a note naming alpha and its reset.
  const moved = await ask(record({ alpha: new Date(now + hour).toISOString() }));
  assert.equal(moved.token, 'tok-b');
  assert.equal(moved.account, 'beta');
  assert.match(moved.note, /account alpha is out until .*so account beta is used/);

  // alpha's reset has passed: alpha again, no note.
  const back = await ask(record({ alpha: new Date(now - hour).toISOString() }));
  assert.equal(back.token, 'tok-a');
  assert.equal(back.note, undefined);

  // No record, or one that is not JSON: as today.
  for (const text of [null, 'not json {']) {
    const r = await ask(text);
    assert.equal(r.token, 'tok-a');
    assert.equal(r.note, undefined);
  }

  // Every account out: the switch's account as today, the note saying when the first resets.
  const all = await ask(record({ alpha: new Date(now + 2 * hour).toISOString(), beta: new Date(now + hour).toISOString() }));
  assert.equal(all.token, 'tok-a');
  assert.match(all.note, /every Claude account is out; the first, beta, resets .*switch's account is used as before/);

  // A hand switch to the account that was marked out clears the mark.
  const swapped = await ask(record({ alpha: new Date(now + hour).toISOString() }, { switchSeen: 'beta' }));
  assert.equal(swapped.token, 'tok-a');

  // Doppler cannot list names while an account is out: unreadable, so the caller keeps its last good token.
  const bad = await ask(record({ alpha: new Date(now + hour).toISOString() }), { run: async (c, a) => { if (a[1] === '--only-names') throw Object.assign(new Error('x'), { code: 'ETIMEDOUT' }); return run(c, a); } });
  assert.equal(bad.token, null);
  assert.equal(bad.unreadable, true);
});

test('SP-651: the title run is sent the task-title rule, with its 5 to 10 word limit', () => {
  const prompt = titlesPrompt();
  assert.ok(prompt.startsWith('# Suggest five titles'));
  assert.match(prompt, /5 to 10 words/);
  assert.match(prompt, /Do this, to that, in\s+this place|Do this to that in this place/i);
  assert.ok(!prompt.includes('name: task-title'), 'the rule\'s front matter is not part of the prompt');
  assert.ok(readFileSync(TITLE_RULE_FILE, 'utf8').includes('5 to 10 words'));
});

test('SP-651: every title-writing skill sends the reader to the task-title skill', () => {
  for (const name of ['loop-spec', 'loop-intake', 'loop-build', 'suggest-next', 'suggest-titles']) {
    const text = readFileSync(new URL(`../.claude/skills/${name}/SKILL.md`, import.meta.url), 'utf8');
    assert.match(text, /task-title/,`${name} names the task-title skill`);
  }
});

test('SP-775: no skill still demands "a verb first", which would undo the place-first shape', () => {
  for (const name of ['loop-spec', 'loop-intake', 'loop-build', 'suggest-next', 'suggest-titles', 'task-title']) {
    const text = readFileSync(new URL(`../.claude/skills/${name}/SKILL.md`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /a verb first|starts? with a verb/i, `${name} restates the old title rule`);
  }
});

test('SP-775: readTitles with count 3 keeps three, 5 to 10 words first then 11, and drops the current title', () => {
  const eleven = 'Make the search box easier to find on the filter bar';
  assert.equal(wordCount(eleven), 11);
  const twelve = 'Make the search box much easier to find on the filter bar';
  assert.equal(wordCount(twelve), 12);
  const out = readTitles([twelve, eleven, ...FIVE.slice(0, 2), 'Move search'].join('\n'), { count: 3 });
  assert.deepEqual(out, [eleven, ...FIVE.slice(0, 2)], 'the 11-word title only after the 5 to 10 word ones are used up; the 12-word one is last choice');
  const current = FIVE[0];
  const all = readTitles([current.toUpperCase(), ...FIVE.slice(1), 'Show the title choices on Add Task'].join('\n'), { count: 3, current });
  assert.equal(all.length, 3);
  assert.ok(!all.some((t) => t.toLowerCase() === current.toLowerCase()), 'none equals the current title');
  assert.throws(() => readTitles(FIVE.slice(0, 2).join('\n'), { count: 3 }), (err) => err.code === 'bad-answer' && /not 3 to/.test(err.message));
});

test('SP-827: the operator\'s renames go before the description, on one line each; with none the input is unchanged', () => {
  const examples = [{ ticket: 'AL-2', from: 'Fix the\n  Size selector', to: 'Fix the Size selector on Chat' }, { ticket: 'AL-1', from: 'Old', to: 'New one' }];
  assert.equal(suggestInput({ description: 'Fix the box', title: 'Box fix', examples }),
    'Titles the operator changed (old => new):\n- Fix the Size selector => Fix the Size selector on Chat\n- Old => New one\n\nDescription: Fix the box\nTitle: Box fix\n');
  assert.equal(suggestInput({ description: 'Fix the box', examples: [] }), 'Description: Fix the box\n');
});

test('SP-827: the title rule asks whether a stranger would understand it, and sends the loops to the examples', () => {
  const rule = readFileSync(TITLE_RULE_FILE, 'utf8');
  assert.match(rule, /never opened the ticket/);
  assert.match(rule, /npm run clickup -- title-examples/);
  assert.match(titlesPrompt(), /Titles the operator changed \(old => new\):/);
});
